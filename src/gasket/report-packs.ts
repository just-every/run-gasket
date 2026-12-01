// Scheduled packs reuse report read models; no evidence files or labor-rate sources are loaded.
import type { Bindings } from '../auth.server'
import { can, type Actor } from './actor'
import { insist, now, one, sha256Hex } from './core'
import { addDays, addMonths } from './dates'
import { performance } from './performance'
import { reliability } from './reliability'
import { availability } from './availability'
import { badActors } from './bad-actors'
import { metrics } from './metrics'
import { historyReport } from './history-report'
import { reconciliation } from './valuation'
import { currentMetricDefinitions } from './metric-definitions'
import { cell } from './audit'
import { PDFDocument, PDFString, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import fontData from '../../public/fonts/inter/inter-report.ttf?inline'

export const MONTHLY_MAINTENANCE = 'monthly-maintenance'
export const MONTHLY_MAINTENANCE_LABEL = 'Monthly maintenance pack'

export function previousMonth(deliveryDay: string) {
  const monthStart = `${deliveryDay.slice(0, 7)}-01`
  return { from: addMonths(monthStart, -1), to: addDays(monthStart, -1) }
}

const monthlyDefinitions = new Set([
  'performance.pm-compliance', 'performance.pm-outcomes',
  'reliability.failures', 'reliability.operating-hours', 'reliability.unknown-hours',
  'reliability.mtbf', 'reliability.mtbf-sample', 'reliability.mttr', 'reliability.mttr-sample',
  'bad-actors.downtime', 'bad-actors.failures', 'bad-actors.duplicate', 'bad-actors.pareto',
])

async function monthlyMaintenance(env: Bindings, actor: Actor, url: URL) {
  const [pm, repairs, ranking] = await Promise.all([
    performance(env, actor, url), reliability(env, actor, url, { includeCoverageSources: true }), badActors(env, actor, url),
  ])
  const link = (path: string) => new URL(path, env.AUTH_ORIGIN).href
  const workLink = (work: { id: string } | null, fallback: string, fragment = '') => link(work ? `/app/work/${work.id}${fragment}` : fallback)
  const reliabilityUrl = link(`/app/reliability${url.search}`)
  return {
    pmCompliance: {
      ...pm.compliance, sourceUrl: link(`/app/performance${url.search}`),
      occurrences: pm.compliance.occurrences.map(occurrence => ({
        ...occurrence, sourceUrl: workLink(occurrence.work, `/app/schedules#schedule-${occurrence.schedule}`),
      })),
    },
    mttr: { ...repairs.mttr, sourceUrl: reliabilityUrl },
    mtbf: { ...repairs.mtbf, sourceUrl: reliabilityUrl },
    reliability: {
      failures: repairs.failures.map(row => ({ ...row, sourceUrl: workLink(row.work, `/app/assets/${row.asset.id}`, `#downtime-${row.id}`) })),
      assets: repairs.assets.map(({ sourcePoints = [], ...row }) => ({
        ...row, sourceUrl: link(`/app/assets/${row.id}`),
        sourcePoints: sourcePoints.map(point => ({ ...point, sourceUrl: link(`/app/assets/${row.id}#meter-point-${point.id}`) })),
      })),
    },
    downtime: {
      minutes: ranking.totals.minutes, failures: ranking.totals.failures, duplicateMinutes: ranking.totals.duplicateMinutes,
      productionDeclared: ranking.productionDeclared, excluded: ranking.excluded, sourceUrl: link(`/app/bad-actors${url.search}`),
    },
    pareto: ranking.byAsset.map(group => ({
      asset: group.key, label: group.label, minutes: group.minutes, failures: group.failures,
      percent: group.percent, cumulativePercent: group.cumulativePercent, sourceUrl: link(`/app/assets/${group.key}`),
      contributors: group.contributors.map(row => ({
        id: row.id, work: row.work, startedOn: row.started_on, minutes: row.minutes, duplicateMinutes: row.duplicateMinutes,
        sourceUrl: workLink(row.work, `/app/assets/${row.asset.id}`, `#downtime-${row.id}`),
      })),
    })),
  }
}

export const REPORTS = { performance, reliability, availability, 'bad-actors': badActors, history: historyReport, valuation: reconciliation, [MONTHLY_MAINTENANCE]: monthlyMaintenance }
export type ReportKind = keyof typeof REPORTS
export async function reportPack(env: Bindings, actor: Actor, kind: ReportKind, filters: Record<string,string>, deliveryDay = actor.today) {
  insist(Object.hasOwn(REPORTS, kind), 'invalid_report')
  insist(can(actor,'board.read') && can(actor,'history.export') && !actor.service, 'forbidden',403)
  const monthly = kind === MONTHLY_MAINTENANCE
  const source = monthly ? 'bad-actors' : kind
  const period = monthly ? previousMonth(deliveryDay) : { from: addDays(deliveryDay, -7), to: addDays(deliveryDay, -1) }
  const url = new URL(`https://gasket.invalid/api/gasket/${source}`)
  for(const [key,value] of Object.entries(filters)) url.searchParams.set(key,value)
  url.searchParams.set('from',period.from);url.searchParams.set('to',period.to)
  const data = await REPORTS[kind](env,actor,url)
  const audit = await one(env,'SELECT COALESCE(MAX(seq),0) AS revision,MAX(at) AS latestAt FROM gk_audit')
  const definitions = currentMetricDefinitions().filter(d=>monthly?monthlyDefinitions.has(d.id):kind==='history'?d.id==='history.events':d.sourceDoor===url.pathname)
  const metadata = { report:kind, period, generatedAt:now(), zone:actor.zone,
    scope:{site:(await one(env,'SELECT name FROM gk_site WHERE singleton=1')).name,filters,role:actor.role,recipient:actor.id,policy:'Current report access only. No original files or individual labor rates.'},
    sourceRevision:audit.revision,latestChangeAt:audit.latestAt,freshness:monthly && actor.today<=period.to
      ? 'Preview generated before month-end from records available so far.'
      : 'Recomputed from retained records at dispatch; external source completeness is not implied.',definitions,
    dashboard:kind==='history'?`/app/assets/${filters.asset}${url.search}`:`/app/${kind==='valuation'?'parts':source}${url.search}`,sourceDoor:url.pathname+url.search }
  const qualityUrl=new URL(url);qualityUrl.searchParams.delete('asset');qualityUrl.searchParams.delete('team')
  const quality=await metrics(env,actor,qualityUrl)
  const sourceQuality={scope:'Site-wide data quality context; independent of the selected report filter.',quality:quality.quality,policy:quality.policy}
  const fingerprint=await sha256Hex(JSON.stringify({data,filters,zone:actor.zone,definitions,sourceQuality,sourceRevision:audit.revision,...(monthly?{period}:{})}))
  return {metadata,fingerprint,data,sourceQuality}
}

// Typed leaf paths preserve every scalar, null and empty container without truncating the dataset.
export function packRows(value: unknown, path = '$'): [string,string,string][] {
  if(value===null) return [[path,'null','']]
  if(typeof value!=='object') return [[path,typeof value,String(value)]]
  const entries=Object.entries(value as object)
  if(!entries.length) return [[path,Array.isArray(value)?'array':'object','']]
  return entries.flatMap(([key,item])=>packRows(item,`${path}[${JSON.stringify(key)}]`))
}
export function packCsv(pack: unknown) {
  const rows = packRows(pack).map(([path, type, value]) => {
    // Double a literal leading apostrophe so it differs from the formula escape added by cell().
    return [path, type, value.startsWith("'") ? `'${value}` : value]
  })
  return [['path','type','value'],...rows].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'
}
export async function packPdf(pack: Awaited<ReturnType<typeof reportPack>>) {
  const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit)
  const font=await pdf.embedFont(Uint8Array.from(atob(fontData.slice(fontData.indexOf(',')+1)),c=>c.charCodeAt(0)),{subset:true})
  const glyphs=new Set(font.getCharacterSet())
  let page=pdf.addPage([595,842]),y=795
  const line=(source:string,size=11,href?:string)=>{
    insist([...source].every(c=>c==='\n'||c==='\t'||glyphs.has(c.codePointAt(0)!)),'pdf_character_not_supported',422)
    for(const paragraph of source.split('\n')) {
      let text=''
      const draw=()=>{
        if(y<48){page=pdf.addPage([595,842]);y=795}
        page.drawText(text,{x:42,y,font,size,color:href?rgb(.07,.26,.52):rgb(.12,.13,.15)})
        if(href)page.node.addAnnot(pdf.context.register(pdf.context.obj({
          Type:'Annot', Subtype:'Link', Rect:[42,y-2,42+font.widthOfTextAtSize(text,size),y+size],
          Border:[0,0,0], A:{S:'URI',URI:PDFString.of(href)},
        })))
        y-=size+5;text=''
      }
      for(const c of paragraph.replace(/\t/g,'    ')){if(text&&font.widthOfTextAtSize(text+c,size)>505)draw();text+=c}draw()
    }
  }
  const title = pack.metadata.report===MONTHLY_MAINTENANCE ? MONTHLY_MAINTENANCE_LABEL : `Gasket ${pack.metadata.report} report`
  pdf.setLanguage('en-US');pdf.setTitle(title)
  line(title,17)
  line(`Period: ${pack.metadata.period.from} to ${pack.metadata.period.to}`)
  line(`Site clock: ${pack.metadata.zone}`)
  line(`Dashboard: ${pack.metadata.dashboard}`)
  line(`Generated: ${new Date(pack.metadata.generatedAt).toISOString()}`)
  line(`Permission: ${pack.metadata.scope.role}; ${pack.metadata.scope.policy}`)
  if ('pmCompliance' in pack.data) {
    const { pmCompliance, downtime, mttr, mtbf, pareto } = pack.data
    const measure = (value: number | null, unit: string) => value === null ? 'Unknown' : `${value}${unit}`
    line(`PM on time: ${measure(pmCompliance.onTimePercent, '%')} (${pmCompliance.onTime} of ${pmCompliance.denominator})`, 12, pmCompliance.sourceUrl)
    const failures = (count: number) => `${count} failure${count === 1 ? '' : 's'}`
    line(`Unplanned downtime: ${downtime.minutes} min (${failures(downtime.failures)})`, 12, downtime.sourceUrl)
    line(`MTTR: ${measure(mttr.minutes, ' min')} (ended failures: ${mttr.sample})`, 12, mttr.sourceUrl)
    line(`MTBF: ${measure(mtbf.hours, ' h')} (${mtbf.operatingHours} run h; covered failures: ${mtbf.failures})`, 12, mtbf.sourceUrl)
    line('Downtime Pareto by asset', 12, downtime.sourceUrl)
    for (const row of pareto) line(`${row.label}: ${row.minutes} min; ${measure(row.cumulativePercent, '%')} cumulative`, 11, row.sourceUrl)
  }
  line('Complete report values and versioned definitions follow. Null means unknown or not applicable.')
  for(const [path,type,value] of packRows(pack)) {
    const href = path.startsWith('$["data"]') && path.endsWith('["sourceUrl"]') ? value : undefined
    line(`${path}: ${type==='null'?'unknown':value||`empty ${type}`}`,11,href)
  }
  const bytes=await pdf.save();insist(bytes.length<=5_000_000,'report_pack_too_large',422);return bytes
}
