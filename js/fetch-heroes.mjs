import { createMlbbClient } from 'mlbb-sdk'
import fs from 'fs'

const client = createMlbbClient({ lang: 'en' })

const roles = ['tank', 'fighter', 'assassin', 'mage', 'marksman', 'support']
const lanes = ['exp', 'mid', 'gold', 'jungle', 'roam']

const seen = new Map()

// 1. Fetch by every position combination
for (const role of roles) {
  for (const lane of lanes) {
    try {
      const res = await client.mlbb.getHeroesByPosition({ role, lane })
      const records = res?.data?.records || []
      for (const r of records) {
        const id = r?.data?.hero_id
        if (id && !seen.has(id)) seen.set(id, r)
      }
    } catch (e) { /* ignore failed combo */ }
  }
}

// 2. Also fetch base getHeroes() (latest/featured)
try {
  const res = await client.mlbb.getHeroes()
  const records = res?.data?.records || []
  for (const r of records) {
    const id = r?.data?.hero_id
    if (id && !seen.has(id)) seen.set(id, r)
  }
} catch (e) {}

// 3. Fill missing IDs (1..134) directly if SDK supports getHeroDetail/getHero
const missingIds = []
for (let i = 1; i <= 134; i++) {
  if (!seen.has(i)) missingIds.push(i)
}

if (missingIds.length && typeof client.mlbb.getHero === 'function') {
  for (const id of missingIds) {
    try {
      const res = await client.mlbb.getHero(id)
      const rec = res?.data?.records?.[0] || res?.data
      if (rec) seen.set(id, rec)
    } catch (e) {}
  }
}

const allRecords = Array.from(seen.values()).map(rec => {
  // Ensure valid structure
  return rec
})

fs.writeFileSync('js/heroes.json', JSON.stringify({
  code: 0,
  message: "OK",
  data: { records: allRecords, total: allRecords.length }
}, null, 2))

console.log(`Saved ${allRecords.length} unique heroes to js/heroes.json`)