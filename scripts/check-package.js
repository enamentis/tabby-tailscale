#!/usr/bin/env node
'use strict'

// Packaging guard: proves the published tarball installs as exactly one
// package. Tabby installs plugins with @npmcli/arborist without
// legacyPeerDeps, so any dependency or peer here would be pulled into the
// user's plugins folder and can conflict with the next plugin they install.
//
// Usage:
//   node scripts/check-package.js            # packs and checks this checkout
//   node scripts/check-package.js <tarball>  # checks an existing tarball

const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const PLUGIN_NAME = require('../package.json').name

// Everything the running Tabby app provides. The bundle may require these at
// runtime; anything else would have to come from the plugin's own dependencies.
const HOST_MODULES = new Set([
    '@angular/core',
    '@angular/common',
    '@angular/forms',
    '@ng-bootstrap/ng-bootstrap',
    'rxjs',
    'rxjs/operators',
    'tabby-core',
    'tabby-ssh',
    'tabby-settings',
    'tabby-terminal',
    'electron',
    'fs',
    'path',
    'child_process',
])

// Imports that exist only to supply types. They must be erased from the bundle.
const TYPE_ONLY_MODULES = new Set(['tabby-ssh', 'tabby-terminal'])

const FORBIDDEN_PACKAGE = /^(?:tabby-|@angular\/|@ng-bootstrap\/|rxjs(?:\/|$)|zone\.js(?:\/|$))/

function run (command, args, options = {}) {
    const result = spawnSync(command, args, {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        ...options,
    })
    if (result.error) {
        throw result.error
    }
    return result
}

function runOrFail (command, args, options = {}) {
    const result = run(command, args, options)
    if (result.status !== 0) {
        const detail = (result.stderr || result.stdout || '').trim()
        throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}${detail ? `\n${detail}` : ''}`)
    }
    return result
}

function packPlugin () {
    const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-tailscale-pack-'))
    try {
        const result = runOrFail('npm', ['pack', '--json', '--pack-destination', destination])
        const packed = JSON.parse(result.stdout)
        if (!Array.isArray(packed) || packed.length !== 1 || !packed[0].filename) {
            throw new Error(`unexpected npm pack output: ${result.stdout}`)
        }
        return path.join(destination, packed[0].filename)
    } catch (error) {
        fs.rmSync(destination, { recursive: true, force: true })
        throw error
    }
}

// Reads one member from the tarball. `tar` ships with every supported CI
// runner and with current Windows, so the guard stays dependency-free.
function readTarballFile (tarball, member) {
    return runOrFail('tar', ['-xOf', tarball, member]).stdout
}

function checkManifest (failures, manifest) {
    for (const field of ['dependencies', 'peerDependencies']) {
        const value = manifest[field]
        if (value && Object.keys(value).length > 0) {
            failures.push(`packed package.json declares ${field}: ${Object.keys(value).join(', ')}`)
        }
    }
}

function checkBundle (failures, bundle) {
    const required = new Set()
    const pattern = /require\(\s*(['"])([^'"]+)\1\s*\)/g
    let match
    while ((match = pattern.exec(bundle)) !== null) {
        required.add(match[2])
    }

    for (const specifier of required) {
        if (TYPE_ONLY_MODULES.has(specifier)) {
            failures.push(`dist/index.js requires type-only module "${specifier}"`)
        } else if (!HOST_MODULES.has(specifier)) {
            failures.push(`dist/index.js requires "${specifier}", which is not a host-provided module`)
        }
    }
    return required
}

function checkInstall (failures, tarball) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-tailscale-install-'))
    try {
        fs.writeFileSync(path.join(scratch, 'package.json'), JSON.stringify({
            name: 'tabby-tailscale-install-guard',
            version: '1.0.0',
            private: true,
        }))

        // --ignore-scripts keeps the guard focused on the dependency graph:
        // Tabby's own stale lifecycle scripts must not turn a dependency-count
        // failure into an unrelated install crash. --no-legacy-peer-deps pins
        // consumer semantics even if the machine running the guard has that
        // config enabled globally.
        const result = run('npm', ['install', '--ignore-scripts', '--no-legacy-peer-deps', '--no-audit', '--no-fund', tarball], { cwd: scratch })
        if (result.status !== 0) {
            const detail = (result.stderr || result.stdout || '').trim()
            failures.push(`tarball install failed with exit ${result.status}${detail ? `\n${detail}` : ''}`)
            return
        }

        const lock = JSON.parse(fs.readFileSync(path.join(scratch, 'package-lock.json'), 'utf8'))
        const installed = Object.keys(lock.packages || {})
            .filter(key => key.startsWith('node_modules/'))
            .map(key => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length))

        const pluginEntry = `node_modules/${PLUGIN_NAME}`
        const extra = [...new Set(installed.filter(name => name !== PLUGIN_NAME))]
        if (!Object.prototype.hasOwnProperty.call(lock.packages, pluginEntry)) {
            failures.push(`tarball install did not place ${PLUGIN_NAME} in node_modules`)
        }
        if (extra.length > 0) {
            failures.push(`tarball install pulled ${extra.length} extra package(s): ${extra.join(', ')}`)
        }
        const forbidden = extra.filter(name => FORBIDDEN_PACKAGE.test(name))
        if (forbidden.length > 0) {
            failures.push(`tarball install pulled forbidden package(s): ${forbidden.join(', ')}`)
        }
        if (installed.length !== 1) {
            failures.push(`tarball install produced ${installed.length} package(s), expected exactly 1 (${PLUGIN_NAME})`)
        }
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
}

function main () {
    const explicitTarball = process.argv[2] ? path.resolve(process.argv[2]) : null
    if (explicitTarball && !fs.existsSync(explicitTarball)) {
        console.error(`check-package: tarball not found: ${explicitTarball}`)
        process.exit(1)
    }

    const tarball = explicitTarball || packPlugin()
    const failures = []

    try {
        checkManifest(failures, JSON.parse(readTarballFile(tarball, 'package/package.json')))

        let bundle
        try {
            bundle = readTarballFile(tarball, 'package/dist/index.js')
        } catch (error) {
            failures.push(`tarball has no package/dist/index.js; run "npm run build" first`)
        }
        if (bundle !== undefined) {
            const required = checkBundle(failures, bundle)
            if (required.size > 0) {
                console.log(`dist/index.js requires: ${[...required].sort().join(', ')}`)
            }
        }

        checkInstall(failures, tarball)
    } catch (error) {
        failures.push(error.message)
    } finally {
        if (!explicitTarball) {
            fs.rmSync(path.dirname(tarball), { recursive: true, force: true })
        }
    }

    if (failures.length > 0) {
        console.error(`\ncheck-package FAILED for ${path.basename(tarball)}:`)
        for (const failure of failures) {
            console.error(`- ${failure}`)
        }
        process.exit(1)
    }

    console.log(`\ncheck-package passed: ${path.basename(tarball)} installs as a single dependency-free package.`)
}

main()
