import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Upload, FileSpreadsheet, Check, AlertTriangle, Layers, Ban, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { useJournal } from '@/lib/journals'
import { money, formatDay } from '@/lib/format'
import { PageHeader } from '@/components/Layout'
import { Card, CardHeader, Field, Select, Spinner, ErrorNote, Badge, Segmented } from '@/components/ui'
import { buildTrades, IMPORT_FIELDS } from '@shared/import.js'

type Built = Record<string, any>

const ROW_MODES = [
  { value: 'fills', label: 'One row per fill' },
  { value: 'trades', label: 'One row per trade' },
]

/** Which shape of export this is, guessed from whether rows open and close. */
function guessRowMode(header: string[]) {
  const squashed = header.map((h) => h.toLowerCase().replace(/[^a-z]/g, ''))
  const hasExit = squashed.some((h) => h.includes('exit') || h.includes('closed') || h.includes('closeprice'))
  return hasExit ? 'trades' : 'fills'
}

export default function Import() {
  const navigate = useNavigate()
  const { journalId, journals } = useJournal()
  const inputRef = useRef<HTMLInputElement>(null)

  const [text, setText] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [rowMode, setRowMode] = useState<string>('fills')
  const [combineSpreads, setCombineSpreads] = useState(true)
  const [mapping, setMapping] = useState<Record<string, number> | null>(null)
  const [target, setTarget] = useState<string>('auto')
  const [excluded, setExcluded] = useState<Set<number>>(new Set())
  const [existingKeys, setExistingKeys] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [done, setDone] = useState<{ imported: number; skipped: number } | null>(null)

  useEffect(() => {
    api.trades.importKeys().then((k) => setExistingKeys(new Set(k))).catch(() => {})
  }, [done])

  const result = useMemo(() => {
    if (!text) return null
    try {
      return buildTrades(text, {
        mapping: mapping ?? undefined,
        rowMode,
        combineSpreads,
        // Auto means each trade picks its own book by what it is; otherwise
        // the whole file lands wherever it was told.
        journalId: target === 'auto' ? null : Number(target),
        journals: target === 'auto' ? journals : null,
      })
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Could not read that file' } as any
    }
  }, [text, mapping, rowMode, target, combineSpreads, journals])

  const trades: Built[] = result?.trades ?? []
  const header: string[] = result?.header ?? []

  // A row is on by default unless it cannot be saved, is already here, or is
  // shares, which this journal has nowhere to put.
  const blocked = useCallback(
    (t: Built) => t.problems.length > 0 || t.shares || existingKeys.has(t.import_key),
    [existingKeys],
  )
  const included = trades.filter((t, i) => !excluded.has(i) && !blocked(t))

  const readFile = (file: File) => {
    setError(null)
    setDone(null)
    setExcluded(new Set())
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = () => {
      const content = String(reader.result ?? '')
      setText(content)
      // Guess the shape once, from the file itself, then leave it to the user.
      try {
        const probe = buildTrades(content, { rowMode: 'fills' })
        setRowMode(guessRowMode(probe.header))
        setMapping(probe.mapping)
      } catch {
        setMapping(null)
      }
    }
    reader.onerror = () => setError(new Error('Could not read that file'))
    reader.readAsText(file)
  }

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.trades.import(included.map(({ problems, shares, ...t }) => t))
      setDone({ imported: res.imported, skipped: res.skipped })
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const journalName = target === 'auto'
    ? 'their books'
    : journals.find((j) => j.id === Number(target))?.name ?? 'this journal'

  return (
    <>
      <PageHeader
        title="Import Trades"
        subtitle="Load a broker export. The file is read in your browser and never leaves this computer."
        actions={<button className="btn-ghost" onClick={() => navigate('/trades')}>Back to trades</button>}
      />

      <div className="space-y-5 px-4 py-5 lg:px-7">
        <ErrorNote error={error} />

        {done && (
          <Card>
            <div className="flex flex-wrap items-center gap-3 p-5">
              <Check size={18} className="text-win" />
              <span className="text-sm font-medium">
                {done.imported} trade{done.imported === 1 ? '' : 's'} imported into {journalName}
                {done.skipped > 0 && `, ${done.skipped} already here and left alone`}
              </span>
              <button className="btn-primary ml-auto" onClick={() => navigate('/trades')}>See them</button>
            </div>
          </Card>
        )}

        {/* Step one: the file */}
        <Card>
          <CardHeader title="The File" subtitle="A CSV of your trade or transaction history" />
          <div className="p-5">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const f = e.dataTransfer.files?.[0]
                if (f) readFile(f)
              }}
              onClick={() => inputRef.current?.click()}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-xl2 border-2 border-dashed border-line bg-surface-2/50 px-6 py-8 text-center transition hover:border-ink-faint"
            >
              {text ? <FileSpreadsheet size={22} className="text-accent" /> : <Upload size={22} className="text-ink-faint" />}
              <p className="text-sm font-medium">{text ? fileName : 'Drop a CSV here, or click to choose one'}</p>
              <p className="text-xs text-ink-faint">
                {text
                  ? `${result?.sourceRows ?? 0} rows read`
                  : 'Most brokers export this from their history or statements page'}
              </p>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) readFile(f)
                  e.target.value = ''
                }}
              />
            </div>
          </div>
        </Card>

        {text && result && !result.error && (
          <>
            {/* Step two: how to read it */}
            <Card>
              <CardHeader title="How To Read It" subtitle="Checked against your file, change anything that looks wrong" />
              <div className="space-y-4 p-5">
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Each row is" hint="A fill is one execution; a trade is already paired">
                    <Segmented value={rowMode} onChange={setRowMode} options={ROW_MODES} />
                  </Field>
                  <Field label="Import into" hint="Automatic sends each trade to the book it belongs in">
                    <Select
                      value={target}
                      options={[
                        { value: 'auto', label: 'The right book for each trade' },
                        ...journals.map((j) => ({ value: String(j.id), label: `All into ${j.name}` })),
                      ]}
                      onChange={(e) => setTarget(e.target.value)}
                    />
                  </Field>
                  {rowMode === 'fills' && (
                    <Field label="Two legs filled together" hint="A vertical arrives as two rows">
                      <Segmented
                        value={combineSpreads ? 'yes' : 'no'}
                        onChange={(v: string) => setCombineSpreads(v === 'yes')}
                        options={[{ value: 'yes', label: 'Make one spread' }, { value: 'no', label: 'Keep separate' }]}
                      />
                    </Field>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {IMPORT_FIELDS.map((f: any) => (
                    <Field key={f.field} label={f.label} hint={f.required ? 'Required' : undefined}>
                      <Select
                        value={String(mapping?.[f.field] ?? '')}
                        placeholder="Not in this file"
                        options={header.map((h, i) => ({ value: String(i), label: h || `Column ${i + 1}` }))}
                        onChange={(e) => {
                          const next = { ...(mapping ?? {}) }
                          if (e.target.value === '') delete next[f.field]
                          else next[f.field] = Number(e.target.value)
                          setMapping(next)
                        }}
                      />
                    </Field>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2 text-[11px]">
                  <Badge>{trades.length} trades from {result.sourceRows} rows</Badge>
                  {result.spreadsFound > 0 && (
                    <Badge tone="accent">
                      <Layers size={11} /> {result.spreadsFound} spread legs combined
                    </Badge>
                  )}
                  {result.rollsFound > 0 && (
                    <Badge tone="accent">
                      <RefreshCw size={11} /> {result.rollsFound} roll{result.rollsFound === 1 ? '' : 's'} kept with their position
                    </Badge>
                  )}
                  {result.skippedRows?.length > 0 && (
                    <Badge tone="neutral">
                      <Ban size={11} /> {result.skippedRows.length} cash rows ignored
                    </Badge>
                  )}
                </div>
              </div>
            </Card>

            {/* Step three: look before you leap */}
            <Card>
              <CardHeader
                title="Preview"
                subtitle={`${included.length} of ${trades.length} will be imported`}
                right={
                  <button className="btn-primary" onClick={run} disabled={busy || !included.length}>
                    {busy ? 'Importing...' : `Import ${included.length} trade${included.length === 1 ? '' : 's'}`}
                  </button>
                }
              />
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      {['', 'Date', 'Ticker', 'Contract', 'Size', 'In', 'Out', 'Book', 'Status', ''].map((h, i) => (
                        <th key={i} className="label px-3 py-2.5">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {trades.map((t, i) => {
                      const dupe = existingKeys.has(t.import_key)
                      const off = excluded.has(i) || blocked(t)
                      const contract = t.strategy === 'vertical'
                        ? `${t.long_strike}/${t.short_strike}${t.option_type?.[0]?.toUpperCase() ?? ''}`
                        : t.option_type
                          ? `${t.strike}${t.option_type[0].toUpperCase()}`
                          : t.asset_class === 'options' ? '--' : 'shares'
                      return (
                        <tr key={i} className={`transition ${off ? 'opacity-45' : 'hover:bg-surface-2/60'}`}>
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={!off}
                              disabled={blocked(t)}
                              aria-label={`Include row ${i + 1}`}
                              onChange={() => {
                                const next = new Set(excluded)
                                if (next.has(i)) next.delete(i)
                                else next.add(i)
                                setExcluded(next)
                              }}
                            />
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-ink-muted tnum">
                            {t.trade_date ? formatDay(t.trade_date, { month: 'short', day: 'numeric', year: '2-digit' }) : '--'}
                          </td>
                          <td className="px-3 py-2 font-semibold">{t.symbol || '--'}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-ink-muted">
                            {contract}
                            {t.strategy === 'vertical' && <span className="ml-1.5 text-[10px] text-accent">SPREAD</span>}
                            {t.rolls?.length > 0 && (
                              <span className="ml-1.5 text-[10px] text-accent">
                                ROLLED {t.rolls.map((r: any) => r.new_strike).join(' / ')}
                              </span>
                            )}
                            {t.expiration && <span className="ml-1.5 text-[11px] text-ink-faint">{t.expiration}</span>}
                          </td>
                          <td className="px-3 py-2 tnum text-ink-muted">{t.contracts ?? '--'}</td>
                          <td className="px-3 py-2 tnum text-ink-muted">{t.entry_premium ?? t.entry_price ?? '--'}</td>
                          <td className="px-3 py-2 tnum text-ink-muted">
                            {t.exits?.length
                              ? `${t.exits.length} fills`
                              : (t.exit_premium ?? t.exit_price ?? '--')}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-[11px] text-ink-muted">
                            {t.shares ? '--' : journals.find((j) => j.id === t.journal_id)?.name ?? '--'}
                          </td>
                          <td className="px-3 py-2">
                            <Badge tone={t.status === 'open' ? 'accent' : 'neutral'}>{t.status}</Badge>
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {dupe && <span className="text-ink-faint">already imported</span>}
                            {!dupe && t.shares && <span className="text-ink-faint">shares, not an option</span>}
                            {!dupe && !t.shares && t.problems.length > 0 && (
                              <span className="inline-flex items-center gap-1 text-loss">
                                <AlertTriangle size={11} /> {t.problems.join(', ')}
                              </span>
                            )}
                            {t.close_method === 'assigned' && <span className="text-ink-faint">assigned</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {!trades.length && (
                <p className="px-5 py-8 text-center text-sm text-ink-faint">
                  No trades came out of that file. Check the column mapping above.
                </p>
              )}
            </Card>
          </>
        )}

        {result?.error && <ErrorNote error={new Error(result.error)} />}
        {busy && <Spinner label="Importing" />}
      </div>
    </>
  )
}
