// The template descriptions match the SQL function that creates the columns.
import { describe, expect, it } from 'vitest'
import { PROJECT_TEMPLATES, TEMPLATE_IDS } from '@/lib/projectTemplates'

const migrations = import.meta.glob<string>('../../../supabase/migrations/*.sql', {
  eager: true,
  query: '?raw',
  import: 'default',
})
// Migrations are named by timestamp, so the last definition is the one in force.
const sql = Object.keys(migrations)
  .sort()
  .map((path) => migrations[path] ?? '')
  .filter((text) => /function public\.create_default_columns/.test(text) && /'family',/.test(text))
  .at(-1)

describe('PROJECT_TEMPLATES', () => {
  it.each(TEMPLATE_IDS)('lists the columns of the %s template, in order', (template) => {
    const rows = [...(sql ?? '').matchAll(/\('(\w+)',\s+'([^']+)',\s+'[^']+',\s+'\w+',\s+(\d+)\)/g)]
    const names = rows
      .filter((row) => row[1] === template)
      .sort((a, b) => Number(a[3]) - Number(b[3]))
      .map((row) => row[2])
    expect(PROJECT_TEMPLATES[template].columns).toEqual(names)
  })
})
