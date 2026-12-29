// Checks what Realtime tells people about a project that isn't theirs, against LOCAL Supabase:
// `node scripts/check-realtime-privacy.mjs` (Node 22+, `supabase start`, `npm ci` in web/).
// It creates three throwaway users and removes them again.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(new URL('../web/package.json', import.meta.url))
const { createClient } = require('@supabase/supabase-js')

const env = JSON.parse(
  execFileSync('supabase', ['status', '-o', 'json'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
)
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL)) {
  throw new Error(`Refusing to run against ${env.API_URL}: local Supabase only.`)
}

const TABLES = ['projects', 'project_members', 'board_columns', 'cards', 'comments', 'today_items']
/** The most a DELETE may name, per table: the replica identity. */
const DELETE_KEYS = {
  projects: ['id'],
  project_members: [],
  board_columns: ['id'],
  cards: ['id'],
  comments: ['id'],
  today_items: [],
}
const PASSWORD = 'local-only-password'
/** Long enough for Realtime to have delivered what it is going to. */
const SETTLE_MS = 1500

const options = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(env.API_URL, env.SECRET_KEY, options)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
/** Every user made, so that a run that stops half-way still removes them. */
const madeIds = []
const check = (isTrue, what) => {
  console.log(`${isTrue ? 'ok  ' : 'FAIL'} ${what}`)
  if (!isTrue) failures.push(what)
}

async function must(request) {
  const { data, error } = await request
  if (error) throw error
  return data
}

async function makeUser(name) {
  const email = `realtime-check-${name}-${crypto.randomUUID()}@example.test`
  const { user } = await must(
    admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true }),
  )
  madeIds.push(user.id)
  const client = createClient(env.API_URL, env.PUBLISHABLE_KEY, options)
  await must(client.auth.signInWithPassword({ email, password: PASSWORD }))
  await client.realtime.setAuth()
  const inbox = await must(admin.from('projects').select('id').eq('created_by', user.id).single())
  return { id: user.id, inboxId: inbox.id, client }
}

/** Listens as broadly as anyone can: every table unfiltered, and filtered on the project. */
async function listen({ client }, projectId) {
  const heard = []
  const channels = []
  for (const filtered of [false, true]) {
    for (const table of TABLES) {
      // Its own channel each: one refused subscription must not take the others with it.
      const channel = client.channel(`check-${table}-${filtered}`)
      const column = { projects: 'id', today_items: 'card_id' }[table] ?? 'project_id'
      if (filtered && table === 'today_items') continue
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          ...(filtered && { filter: `${column}=eq.${projectId}` }),
        },
        (event) => heard.push({ ...event, filtered }),
      )
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no subscription to ${table}`)), 20_000)
        channel.on('system', {}, () => {
          clearTimeout(timer)
          resolve()
        })
        channel.subscribe()
      })
      channels.push(channel)
    }
  }
  return { heard }
}

/**
 * What a member could try in order to hear of a co-member's removal after leaving: a DELETE filter on
 * that row's replica_id (see the migration). Resolves once Realtime has answered, so that hearing
 * nothing later means something.
 */
async function listenForReplicaId({ client }, replicaId) {
  const heard = []
  const channel = client.channel('check-replica-id')
  channel.on(
    'postgres_changes',
    {
      event: 'DELETE',
      schema: 'public',
      table: 'project_members',
      filter: `replica_id=eq.${replicaId}`,
    },
    (event) => heard.push(event),
  )
  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no answer to the replica_id filter')), 20_000)
    channel.on('system', {}, (payload) => {
      clearTimeout(timer)
      resolve(payload)
    })
    channel.subscribe()
  })
  const isRefused =
    answer.status === 'error' && answer.message.includes('invalid column for filter replica_id')
  // Any other failure would also hear nothing, and prove nothing.
  return { heard, isRefused, isAnswered: isRefused || answer.status === 'ok' }
}

const hasData = (event) => Object.keys(event.new ?? {}).length > 0
/**
 * A row about anything but the listener's own Life Inbox and Today. Signing up creates the inbox
 * just before listening starts, and Realtime may still deliver those rows to the person they belong to.
 */
const isForeign = (event, { id, inboxId }) => {
  if (!hasData(event)) return false
  if (event.table === 'today_items') return event.new.user_id !== id
  return (event.table === 'projects' ? event.new.id : event.new.project_id) !== inboxId
}
const of = (heard, table, type) =>
  heard.filter((event) => event.table === table && event.eventType === type)

const users = []
try {
  for (const name of ['owner', 'member', 'stranger']) users.push(await makeUser(name))
  const [owner, member, stranger] = users
  const project = await must(
    admin.from('projects').select('id').eq('created_by', owner.id).single(),
  )
  const column = await must(
    admin.from('board_columns').select('id').eq('project_id', project.id).limit(1).single(),
  )
  await must(
    admin
      .from('project_members')
      .insert({ project_id: project.id, user_id: member.id, role: 'editor' }),
  )
  const anon = {
    id: null,
    inboxId: null,
    client: createClient(env.API_URL, env.PUBLISHABLE_KEY, options),
  }

  const ears = {}
  const listeners = { owner, member, stranger, anon }
  for (const [name, who] of Object.entries(listeners)) {
    ears[name] = await listen(who, project.id)
  }
  const { replica_id: memberReplicaId } = await must(
    admin
      .from('project_members')
      .select('replica_id')
      .match({ project_id: project.id, user_id: member.id })
      .single(),
  )
  const saved = await listenForReplicaId(owner, memberReplicaId)
  await wait(SETTLE_MS)

  /**
   * Waits until the owner, who is entitled to all of it, has heard this many events, then a little
   * longer for the others. A slow Realtime must not pass as one that told them nothing.
   */
  const delivered = async (table, type, count) => {
    const deadline = Date.now() + 30_000
    const heard = () => of(ears.owner.heard, table, type).filter((event) => !event.filtered).length
    while (heard() < count && Date.now() < deadline) await wait(100)
    check(heard() >= count, `delivered: ${table} ${type}`)
    await wait(SETTLE_MS)
  }
  const sent = new Map()
  const owed = (table, type) => {
    const key = `${table} ${type}`
    sent.set(key, (sent.get(key) ?? 0) + 1)
    return delivered(table, type, sent.get(key))
  }

  const changes = async (title) => {
    const card = await must(
      admin
        .from('cards')
        .insert({ project_id: project.id, column_id: column.id, title, position: 1 })
        .select()
        .single(),
    )
    await owed('cards', 'INSERT')
    await must(
      admin
        .from('cards')
        .update({ title: `${title} edited` })
        .eq('id', card.id),
    )
    const comment = await must(
      admin
        .from('comments')
        .insert({
          project_id: project.id,
          card_id: card.id,
          author_type: 'user',
          author_id: owner.id,
          body: 'private words',
        })
        .select()
        .single(),
    )
    const extra = await must(
      admin
        .from('board_columns')
        .insert({
          project_id: project.id,
          name: title,
          slug: `check-${card.id}`,
          category: 'todo',
          position: 9999,
        })
        .select()
        .single(),
    )
    await must(admin.from('projects').update({ name: title }).eq('id', project.id))
    const pin = { user_id: owner.id, day: '2030-01-01', card_id: card.id }
    await must(admin.from('today_items').insert({ ...pin, rank: 1 }))
    await owed('today_items', 'INSERT')
    await owed('cards', 'UPDATE')
    await owed('comments', 'INSERT')
    await owed('board_columns', 'INSERT')
    await owed('projects', 'UPDATE')
    await must(admin.from('today_items').update({ rank: 2 }).match(pin))
    await owed('today_items', 'UPDATE')
    for (const [table, match] of [
      ['today_items', pin],
      ['comments', { id: comment.id }],
      ['cards', { id: card.id }],
      ['board_columns', { id: extra.id }],
    ]) {
      await must(admin.from(table).delete().match(match))
      // A shared database: others' deletions count too, so settle rather than count.
      await wait(SETTLE_MS)
    }
  }

  await changes('before')
  for (const table of ['projects', 'board_columns', 'cards', 'comments', 'today_items']) {
    const type = table === 'projects' ? 'UPDATE' : 'INSERT'
    check(of(ears.owner.heard, table, type).some(hasData), `the owner hears ${table} ${type}`)
  }
  check(of(ears.member.heard, 'cards', 'INSERT').some(hasData), 'a member hears cards')
  check(
    !ears.member.heard.some((event) => event.table === 'today_items' && hasData(event)),
    "a member hears nothing about another member's Today",
  )
  for (const name of ['stranger', 'anon']) {
    const leaked = ears[name].heard.filter((event) => isForeign(event, listeners[name]))
    check(leaked.length === 0, `${name} receives nobody else's row (${leaked.length})`)
  }

  // Removal: the member hears of it, and then nothing more. The event names nothing, so it can only
  // be heard unfiltered, and everyone signed in hears it.
  const removals = (name) =>
    of(ears[name].heard, 'project_members', 'DELETE').filter((event) => !event.filtered).length
  const removalsBefore = { member: removals('member'), stranger: removals('stranger') }
  await must(
    admin.from('project_members').delete().match({ project_id: project.id, user_id: member.id }),
  )
  await owed('project_members', 'DELETE')
  check(removals('member') > removalsBefore.member, 'a removed member hears of the removal')
  // Without this the key check below would pass for a stranger who heard nothing.
  check(removals('stranger') > removalsBefore.stranger, 'a stranger hears of the removal too')
  check(
    saved.isAnswered && saved.heard.length === 0,
    `a saved replica_id tells a member nothing (${saved.isRefused ? 'filter refused' : `heard ${saved.heard.length}`})`,
  )
  const seenBefore = ears.member.heard.length
  await changes('after')
  const after = ears.member.heard.slice(seenBefore)
  check(
    !after.some((event) => isForeign(event, member)),
    'a removed member receives no row afterwards',
  )

  for (const name of ['stranger', 'anon', 'member']) {
    const deletes = ears[name].heard.filter((event) => event.eventType === 'DELETE')
    const tooMuch = deletes.filter((event) =>
      Object.keys(event.old).some((key) => !DELETE_KEYS[event.table].includes(key)),
    )
    check(tooMuch.length === 0, `${name}: a DELETE names no more than the primary key`)
    if (name === 'anon') {
      check(
        deletes.every((event) => Object.keys(event.old).length === 0),
        'anon: a DELETE names nothing at all',
      )
    }
    const seen = new Set(deletes.map((event) => `${event.table}(${Object.keys(event.old)})`))
    console.log(`     ${name} received DELETE: ${[...seen].join(', ') || 'none'}`)
  }
} finally {
  for (const id of madeIds) await admin.auth.admin.deleteUser(id)
}

console.log(failures.length ? `${failures.length} check(s) failed.` : 'All checks passed.')
process.exit(failures.length ? 1 : 0)
