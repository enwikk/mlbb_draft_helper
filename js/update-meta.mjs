import { createMlbbClient } from 'mlbb-sdk'
import fs from 'fs'

const client = createMlbbClient({ lang: 'en' })

// Normalize hero names for reliable cross-source matching
const norm = s => String(s || '').toLowerCase().trim()
const numberOrNull = value => {
  if (value == null || value === '') return null
  const n = Number(String(value).replace('%', '').trim())
  return Number.isFinite(n) ? n : null
}
const rateOrNull = value => {
  const n = numberOrNull(value)
  return n == null ? null : n <= 1 ? n * 100 : n
}

function extractArray(obj) {
  if (!obj) return []
  if (Array.isArray(obj)) return obj
  if (Array.isArray(obj.records)) return obj.records
  if (Array.isArray(obj.list)) return obj.list
  if (Array.isArray(obj.rankings)) return obj.rankings
  if (Array.isArray(obj.heroes)) return obj.heroes
  if (Array.isArray(obj.items)) return obj.items
  if (Array.isArray(obj.data)) return obj.data
  if (typeof obj === 'object') {
    for (const v of Object.values(obj)) {
      const found = extractArray(v)
      if (found.length) return found
    }
  }
  return []
}

async function fetchRoneRankings() {
  try {
    const pageSize = 20
    const first = await client.mlbb.getHeroRanks({ rank: 'mythic', days: 7, size: pageSize, index: 1 })
    console.log('getHeroRanks raw keys:', Object.keys(first || {}))
    if (first?.data && !Array.isArray(first.data)) console.log('res.data keys:', Object.keys(first.data))
    const records = extractArray(first)
    const total = Number(first?.data?.total || records.length)
    const pages = Math.ceil(total / pageSize)
    for (let page = 2; page <= pages; page++) {
      const next = await client.mlbb.getHeroRanks({ rank: 'mythic', days: 7, size: pageSize, index: page })
      const pageRecords = extractArray(next)
      if (!pageRecords.length) break
      records.push(...pageRecords)
    }
    console.log(`Rone Arena rankings: ${records.length}/${total} records`)
    return records
  } catch (err) {
    console.warn('Rone Arena rankings failed:', err.message)
    return []
  }
}

async function fetchMlbbdexRankings() {
  try {
    const r = await fetch('https://mlbbdex.com/api/v1/rankings')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const j = await r.json()
    return extractArray(j?.data ?? j)
  } catch (err) {
    console.warn('MLBBDex rankings fallback failed:', err.message)
    return []
  }
}

async function fetchMlbbdexCatalogue() {
  const catalogue = {}
  try {
    const r = await fetch('https://mlbbdex.com/api/v1/heroes')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const j = await r.json()
    const list = extractArray(j?.data ?? j)
    for (const h of list) {
      const name = h.name || h.hero || h.slug
      if (name) catalogue[name] = h
    }
    console.log(`MLBBDex catalogue: ${Object.keys(catalogue).length} heroes`)
  } catch (err) {
    console.warn('MLBBDex catalogue failed:', err.message)
  }
  return catalogue
}

async function fetchPhilippinesProStats() {
  try {
    const r = await fetch('https://arena.fastapicloud.dev/api/esports/ph/statistics/heroes')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const j = await r.json()
    const heroes = extractArray(j?.heroes ?? j?.data ?? j)
    console.log(`Philippines Pro hero statistics: ${heroes.length} records`)
    return heroes
  } catch (err) {
    console.warn('Philippines Pro rankings failed:', err.message)
    return []
  }
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>|<\/div>|<\/h[1-6]>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&uarr;|â†‘/gi, String.fromCharCode(8593))
    .replace(/&darr;|â†“/gi, String.fromCharCode(8595))
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(new RegExp(String.fromCharCode(0x00e2,0x2020,0x2018), 'g'), String.fromCharCode(8593))
    .replace(new RegExp(String.fromCharCode(0x00e2,0x2020,0x201c), 'g'), String.fromCharCode(8595))
    .replace(/\r/g, '')
}

function patchKind(symbol, context = '') {
  if (symbol.codePointAt?.(0) === 8593) return 'buff'
  if (symbol.codePointAt?.(0) === 8595) return 'nerf'
  if (symbol === '↑' || /\bbuff(?:ed)?\b/i.test(context)) return 'buff'
  if (symbol === '↓' || /\bnerf(?:ed)?\b/i.test(context)) return 'nerf'
  return 'adjustment'
}

async function fetchPatchNotes(catalogue) {
  try {
    const listResponse = await fetch('https://arena.fastapicloud.dev/api/news?channel=patch&size=5&lang=en')
    if (!listResponse.ok) throw new Error(`patch list HTTP ${listResponse.status}`)
    const listJson = await listResponse.json()
    const records = extractArray(listJson?.data ?? listJson)
    const latestRecordId = records[0]?.id
    const patches = []
    const byHero = {}
    for (const record of records) {
      const id = record?.id
      const title = record?.data?.title
      if (!id || !title) continue
      const articleResponse = await fetch(`https://arena.fastapicloud.dev/api/news/${id}?lang=en`)
      if (!articleResponse.ok) continue
      const articleJson = await articleResponse.json()
      const article = articleJson?.data?.records?.[0]?.data
      if (!article?.body) continue
      const text = stripHtml(article.body)
      const patch = {
        version: String(title).replace(/\s+PATCH NOTES.*$/i, '').trim(),
        title,
        date: article.start_time ? new Date(Number(article.start_time)).toISOString() : null,
        source: `https://arena.fastapicloud.dev/api/news/${id}`,
        heroes: []
      }
      for (const heroName of Object.keys(catalogue)) {
        const escaped = heroName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const match = text.match(new RegExp(`\\[${escaped}\\]\\s*\\((↑|↓|~)\\)`, 'i'))
        const marker = match || text.match(new RegExp(`\\[${escaped}\\]\\s*\\(([^)]+)\\)`, 'i'))
        if (!marker) continue
        const context = text.slice(Math.max(0, marker.index - 260), marker.index + 700)
        const type = patchKind(marker[1], context)
        const impact = type === 'buff' ? 3 : type === 'nerf' ? -3 : 0
        const rawSummary = text.slice(marker.index).split(/\n+/).map(line => line.trim()).filter(Boolean).slice(1, 4).join(' ').replace(/\s+/g, ' ')
        const summary = (rawSummary.match(/^.*?[.!?](?:\s|$)/)?.[0] || rawSummary).slice(0, 180).trim()
        const entry = { hero: heroName, type, impact, patch: patch.version, summary: summary || `${type} in ${patch.version}` }
        patch.heroes.push(entry)
        if (id === latestRecordId && !byHero[heroName]) byHero[heroName] = entry
      }
      patches.push(patch)
    }
    const latest = patches[0]
    console.log(`Patch notes: ${patches.length} patches, ${latest?.heroes?.length || 0} parsed hero changes in ${latest?.version || 'unknown'}`)
    return { patches, byHero }
  } catch (err) {
    console.warn('Patch notes failed:', err.message)
    return { patches: [], byHero: {} }
  }
}

/* Skin image manifest generation removed with the screenshot importer.
async function fetchMlbbdexSkins(catalogue) {
  const skins = []
  const entries = Object.entries(catalogue).filter(([, h]) => h?.slug)
  const base = 'https://mlbbdex.com'
  for (let start = 0; start < entries.length; start += 8) {
    const batch = entries.slice(start, start + 8)
    const results = await Promise.allSettled(batch.map(async ([heroName, summary]) => {
      const r = await fetch(`${base}/api/v1/heroes/${encodeURIComponent(summary.slug)}`)
      if (!r.ok) throw new Error(`${summary.slug} HTTP ${r.status}`)
      const j = await r.json()
      const hero = j?.data || j
      const skinImages = hero?.images?.skins || {}
      return (hero?.skins || []).map(skin => ({
        hero: hero.name || heroName,
        heroSlug: hero.slug || summary.slug,
        id: String(skin.id),
        name: skin.name,
        rarity: skin.rarity || null,
        release: skin.release || null,
        image: skinImages[String(skin.id)] ? new URL(skinImages[String(skin.id)], base).href : null
      })).filter(skin => skin.name && skin.image)
    }))
    for (const result of results) if (result.status === 'fulfilled') skins.push(...result.value)
    console.log(`MLBBDex skin profiles: ${Math.min(start + batch.length, entries.length)}/${entries.length}`)
  }
  return skins
}
*/

async function updateMeta() {
  console.log('Fetching hero rankings from mlbb-sdk...')

  // 1. Live rankings (Rone Arena -> MLBBDex fallback)
  let records = await fetchRoneRankings()
  if (!records.length) {
    console.warn('No ranking records from mlbb-sdk. Trying MLBBDex /api/v1/rankings...')
    records = await fetchMlbbdexRankings()
  }

  // 2. Hero catalogue from MLBBDex
  const catalogue = await fetchMlbbdexCatalogue()

  if (!records.length && !Object.keys(catalogue).length) {
    throw new Error('No data from either Rone Arena or MLBBDex')
  }

  // 3. Official patch notes. Patch impact is intentionally a small signal;
  // current performance and composition fit remain more important.
  const patchData = await fetchPatchNotes(catalogue)

  const meta = {
    updated: new Date().toISOString(),
    source: 'Rone Arena (mlbb-sdk) + MLBBDex API',
    scopeLabel: 'Global Ranked',
    scopeNote: 'Global Mythic ranked data over the last 7 days; not Philippines-only data.',
    scope: 'global_ranked',
    rank: 'mythic',
    days: 7,
    heroes: {}
  }

  // Build lowercase lookup so "yve" matches "Yve" etc.
  const catalogueByLower = {}
  for (const name of Object.keys(catalogue)) {
    catalogueByLower[norm(name)] = name
  }

  // 4. Merge ranking stats (win/pick/ban/tier)
  for (const r of records) {
    const row = r?.data && typeof r.data === 'object' ? r.data : r
    // mlbb-sdk returns HeroRankStat as main_hero.data.name.
    const rawName = row.hero_name || row.name || row.hero?.name || row.hero?.data?.name || row.main_hero?.name || row.main_hero?.data?.name || row.main_hero_name
    if (!rawName) continue
    const name = catalogueByLower[norm(rawName)] || rawName

    if (!meta.heroes[name]) meta.heroes[name] = {}
    const winRate = rateOrNull(row.main_hero_win_rate ?? row.win_rate ?? row.winRate)
    const pickRate = rateOrNull(row.main_hero_appearance_rate ?? row.pick_rate ?? row.pickRate)
    const banRate = rateOrNull(row.main_hero_ban_rate ?? row.ban_rate ?? row.banRate)
    if (winRate != null) meta.heroes[name].winRate = winRate
    if (pickRate != null) meta.heroes[name].pickRate = pickRate
    if (banRate != null) meta.heroes[name].banRate = banRate
    if (row.tier) meta.heroes[name].tier = row.tier
  }

  // 5. Merge catalogue roles/lanes/slug (and direct rates if present)
  for (const [name, h] of Object.entries(catalogue)) {
    if (!meta.heroes[name]) meta.heroes[name] = {}
    meta.heroes[name].role = h.role || meta.heroes[name].role || null
    meta.heroes[name].lane = h.lane || meta.heroes[name].lane || null
    meta.heroes[name].slug = h.slug || meta.heroes[name].slug || null
    if (patchData.byHero[name]) meta.heroes[name].patch = patchData.byHero[name]
    if (meta.heroes[name].winRate == null && h.winRate != null) meta.heroes[name].winRate = rateOrNull(h.winRate)
    if (meta.heroes[name].pickRate == null && h.pickRate != null) meta.heroes[name].pickRate = rateOrNull(h.pickRate)
    if (meta.heroes[name].banRate == null && h.banRate != null) meta.heroes[name].banRate = rateOrNull(h.banRate)
    if (!meta.heroes[name].tier && h.tier) meta.heroes[name].tier = h.tier
  }

  meta.patches = patchData.patches

  fs.writeFileSync('js/meta.json', JSON.stringify(meta, null, 2))
  console.log(`Saved meta.json for ${Object.keys(meta.heroes).length} heroes.`)

  // PH Pro is a separate profile: current Philippine professional-league season,
  // not Philippine ranked-server data. Pick/ban rates are shares of all recorded
  // professional picks/bans because the endpoint provides counts.
  const phRecords = await fetchPhilippinesProStats()
  if (phRecords.length) {
    const totalPicks = phRecords.reduce((sum, row) => sum + Number(row?.picks || 0), 0)
    const totalBans = phRecords.reduce((sum, row) => sum + Number(row?.bans || 0), 0)
    const phMeta = {
      updated: new Date().toISOString(),
      source: 'Rone Arena Philippines professional league statistics',
      scopeLabel: 'Philippines Pro',
      scopeNote: 'PH professional-league season data; not Philippine ranked-server data.',
      scope: 'ph_pro',
      rank: null,
      days: null,
      heroes: {}
    }
    for (const row of phRecords) {
      const rawName = row?.hero?.name || row?.name
      if (!rawName) continue
      const name = catalogueByLower[norm(rawName)] || rawName
      const picks = Number(row.picks || 0), bans = Number(row.bans || 0), wins = Number(row.wins || 0)
      phMeta.heroes[name] = {
        winRate: picks > 0 ? numberOrNull(row.win_rate) : null,
        pickRate: picks > 0 && totalPicks ? picks / totalPicks * 100 : null,
        banRate: bans > 0 && totalBans ? bans / totalBans * 100 : null,
        picks, bans, wins
      }
      if (patchData.byHero[name]) phMeta.heroes[name].patch = patchData.byHero[name]
    }
    for (const [name, h] of Object.entries(catalogue)) {
      if (!phMeta.heroes[name]) phMeta.heroes[name] = {}
      phMeta.heroes[name].role = h.role || null
      phMeta.heroes[name].lane = h.lane || null
      phMeta.heroes[name].slug = h.slug || null
      if (patchData.byHero[name]) phMeta.heroes[name].patch = patchData.byHero[name]
    }
    phMeta.patches = patchData.patches
    fs.writeFileSync('js/meta-ph-pro.json', JSON.stringify(phMeta, null, 2))
    console.log(`Saved meta-ph-pro.json for ${Object.keys(phMeta.heroes).length} heroes.`)
  }
}

updateMeta().catch(err => {
  console.error('Error updating meta:', err.message)
  process.exit(1)
})
