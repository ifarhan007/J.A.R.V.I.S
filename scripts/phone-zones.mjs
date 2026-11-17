/**
 * Copy the dashboard's world-clock list (src/ui/worldzones.ts) to the phone
 * page as mobile/zones.js, so both show the same countries and cities.
 * Run after editing worldzones.ts:
 *
 *   node scripts/phone-zones.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(ROOT, 'src', 'ui', 'worldzones.ts'), 'utf8')

const rows = []
// Each entry is ['Country', 'City', 'Area/Zone'], quoted with ' or ".
const entry = /\[\s*(['"])(.*?)\1\s*,\s*(['"])(.*?)\3\s*,\s*(['"])(.*?)\5\s*\]/g
for (const m of src.matchAll(entry)) rows.push([m[2], m[4], m[6]])
if (rows.length < 100) throw new Error(`only ${rows.length} zones found; has worldzones.ts changed shape?`)

writeFileSync(
  join(ROOT, 'mobile', 'zones.js'),
  "/* Generated from src/ui/worldzones.ts by scripts/phone-zones.mjs: every country's clock, [country, city, zone]. */\n" +
    "'use strict'\n" +
    `window.JARVIS_ZONES = ${JSON.stringify(rows)}\n`,
)
console.log(`${rows.length} zones written to mobile/zones.js`)
