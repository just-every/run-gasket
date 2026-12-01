import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, resumeD1Import, sha256, undoD1Import, type D1ImportContext, type Diagnostic, type Json, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { all, commit, GasketError, insist, now, one, stmt, sha256Hex } from '../core'
import { Input } from '../input'
import { toMilli } from '../quantity'
import { codeList, matchCode } from '../codes'
import { statusList } from '../work-fields'
import { holds, LEVELS, type Level } from '../hierarchy'
import { addMonths, isDate } from '../dates'
import { columnKey, columns } from './csv'
import { assetCustomMapping } from './maintainx-custom'
import { genericTargets } from './generic-target'
import { HEADERS, mapWorkRow, mappingObject, dateValue, type MappingContext, type SheetKind } from './generic-mapping'
import { readSpreadsheet } from './spreadsheet'
import { mapExtra } from './generic-extra'
import { isUpkeepKind, resolveUpkeepAsset, upkeepColumns, upkeepRow, upkeepSourceId, UPKEEP_SCOPE, validateUpkeepRow } from './upkeep'

import { UPKEEP_ASSETS, UPKEEP_GAPS, mapUpkeepAsset, orderUpkeepAssets, upkeepColumns as assetExportColumns, upkeepMappedColumns } from './upkeep-assets'

const destination='generic-register'
const providers = {
  spreadsheet: { namespace: 'spreadsheet', mappingVersion: 'spreadsheet-1', label: 'Spreadsheet' },
  upkeep: { namespace: 'upkeep', mappingVersion: 'upkeep-3', label: 'UpKeep' },
} as const
type Provider = keyof typeof providers
const isProvider = (value: string): value is Provider => Object.hasOwn(providers, value)
export const genericId=(kind:string,id:string)=>sha256(`gasket:spreadsheet:${kind}:${id}`)
export const genericContext=(env:Bindings,actor:Actor,provider:Provider='spreadsheet',mappingVersion:string=providers[provider].mappingVersion):D1ImportContext=>{
  const { namespace } = providers[provider]
  return {destination,namespace,mappingVersion,storage:{database:env.DB as never,targets:genericTargets(actor.id,provider,mappingVersion)},authorization:{principalId:'role:import',predicate:()=>capabilitySql(actor.sessionId,'import.run')},batchSize:20,maxBatches:3}
}

async function buildSpreadsheet(env:Bindings,actor:Actor,input:Input){
  requireCapability(actor,'import.run')
  const provider = input.text('provider', { optional: true, max: 12 }) || 'spreadsheet'
  insist(isProvider(provider), 'invalid_import_provider')
  const upkeep = provider === 'upkeep', { namespace, mappingVersion, label } = providers[provider]
  const nativeId = (kind: string, id: string) => upkeep ? sha256(`gasket:upkeep:${kind}:${id}`) : genericId(kind, id)
  const dateFormat=input.text('dateFormat',{optional:true,max:3})||'MDY';insist(dateFormat==='MDY'||dateFormat==='DMY','invalid_dateFormat')
  const selected=input.text('entity',{max:12}) as SheetKind;insist(Object.hasOwn(HEADERS,selected),'invalid_entity')
  insist(!upkeep || isUpkeepKind(selected), 'Choose UpKeep assets, work orders or calendar PMs')
  let file
  if(input.has('spreadsheet_b64')){
    const encoded=input.text('spreadsheet_b64',{max:14_000_000});insist(/^[A-Za-z0-9+/]*={0,2}$/.test(encoded),'invalid_base64')
    file={filename:input.text('spreadsheet_name',{max:200}),bytes:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}
  }else file=await input.file('spreadsheet',{maxBytes:10_000_000})
  insist(file,'missing_spreadsheet')
  insist(!upkeep || /\.(csv|xlsx)$/i.test(file.filename), 'UpKeep exports must be CSV or XLSX')
  const sheets=await readSpreadsheet(file.bytes,file.filename),hash=await sha256Hex(file.bytes)
  insist(!upkeep || sheets.length === 1, 'Upload one UpKeep export per file')
  const encoded=btoa(Array.from(file.bytes,b=>String.fromCharCode(b)).join(''))
  const carry:Record<string,string>={entity:selected,dateFormat,spreadsheet_b64:encoded,spreadsheet_name:file.filename}
  const defaultChecklist = upkeep && selected === 'pms' ? input.text('defaultChecklist', { optional: true, max: 100 }) : ''
  if (upkeep) Object.assign(carry, { provider, ...(selected === 'pms' ? { defaultChecklist } : {}) })
  const mappingKeys = ['assetMapping', 'userMapping', 'teamMapping']
  if (upkeep && selected !== 'assets') mappingKeys.push('locationMapping')
  if (upkeep && selected === 'work') mappingKeys.push('statusMapping')
  if (upkeep && selected === 'pms') mappingKeys.push('checklistMapping')
  const sourceMappings=Object.fromEntries(mappingKeys.map(key=>{
    const supplied=mappingObject(input.has(key)?input.json(key):undefined),sources=input.list(`${key}Source`,{keepEmpty:true}),targets=input.list(`${key}Target`,{keepEmpty:true})
    insist(sources.length===targets.length,'invalid_source_mapping')
    for(const [index,source]of sources.entries())if(targets[index])supplied[source]=targets[index];else delete supplied[source]
    return [key,supplied]
  }))
  for(const [key,value]of Object.entries(sourceMappings))carry[key]=JSON.stringify(value)
  const customMapping=mappingObject(input.has('customMapping')?input.json('customMapping'):undefined)
  const customColumns=input.list('customColumn',{keepEmpty:true}),customIds=input.list('customField',{keepEmpty:true})
  insist(customColumns.length===customIds.length&&new Set(customColumns).size===customColumns.length,'invalid_custom_mapping')
  customColumns.forEach((column,index)=>{customMapping[column]=customIds[index]})
  carry.customMapping=JSON.stringify(customMapping)
  const tables=await Promise.all(sheets.map(async sheet=>{
    const kind=(sheets.length===1?selected:sheet.name.toLowerCase()) as SheetKind
    insist(Object.hasOwn(HEADERS,kind),'Unknown worksheet: use assets, parts, locations, pms or work')
    const header=sheet.rows[0]??[],read=columns(header)
    insist(header.length===new Set(header.map(h=>h.trim().toLowerCase())).size&&!header.some(h=>!h.trim()),'Duplicate or empty column name')
    const upstream = upkeep && isUpkeepKind(kind) ? upkeepColumns(kind, header) : null
    insist(upstream || read.has('Source ID'),`${kind}: Source ID column required`)
    const custom=kind==='work'||kind==='pms'?null:await assetCustomMapping(env,Input.of({customMapping}),header,kind==='parts'?'part':kind==='locations'?'location':'asset')
    return {...sheet,kind,custom,upstream}
  }))
  const records:SourceRecord[]=[],identities=new Set<string>()
  const mappedRows = new Map<string, {
    cells: Record<string, string>
    assetSourceId: string
    parentSourceId: string
    locationSourceId: string
    holdStatus: string
    originalOnly: () => string[]
    use: (...aliases: string[]) => string
    validate: (cells: Record<string, string>) => void
  }>()
  for(const table of tables.sort((a,b)=>['locations','assets','parts','pms','work'].indexOf(a.kind)-['locations','assets','parts','pms','work'].indexOf(b.kind)))for(const [index,row]of table.rows.slice(1).entries()){
    const cells=Object.fromEntries(table.rows[0].map((name,n)=>[name,row[n]??'']))
    if (upkeep) insist(!row.slice(table.rows[0].length).some(Boolean), `UpKeep row ${index + 2} has data beyond its column headings`)
    const kind = table.kind, reader = table.upstream?.(cells)
    const id = reader && isUpkeepKind(kind) ? upkeepSourceId(kind, reader.get) : columns(Object.keys(cells)).get(Object.values(cells), 'Source ID')
    const identity=`${kind}:${id||`no-id-${index+2}`}`,sourceId=identities.has(identity)?`${identity}:duplicate-${index+2}`:identity;identities.add(identity)
    records.push({namespace,kind:table.kind,sourceId,payload:cells,payloadHash:sha256(canonicalJson(cells)),artifactHash:hash,location:{artifact:file.filename,pointer:table.name,row:index+2}})
    if (reader && isUpkeepKind(kind)) {
      const { get, use, originalOnly } = reader
      const normalized = upkeepRow(kind, get, use)
      const locationSourceId = normalized['Asset ID'] ? '' : get('Location ID')
      if (locationSourceId && Object.hasOwn(sourceMappings.locationMapping ?? {}, locationSourceId)) {
        const location = sourceMappings.locationMapping[locationSourceId].trim()
        normalized.Location = Input.of({ location }).text('location', { optional: true, max: 160 })
        if (normalized.Location) use('Location ID')
      } else if (normalized.Location && kind !== 'assets') {
        use('Location Name', 'Location')
      }
      const exportedStatus = get('Work Order Status', 'Status')
      const holdStatus = normalized.Status === 'on hold' ? get('Custom Work Order Status') || exportedStatus.split(/\s+-\s+/, 2)[1] || 'On Hold' : ''
      mappedRows.set(sourceId, { cells: normalized, assetSourceId: get('Asset ID'), parentSourceId: get('Parent Asset ID'), locationSourceId, holdStatus, originalOnly, use,
        validate: cells => validateUpkeepRow(kind, get, cells) })
    }
  }
  const context:MappingContext={actor,order:dateFormat,assets:await all(env,'SELECT id,tag,name,level FROM gk_assets WHERE retired_at IS NULL'),members:await all(env,`SELECT m.id,m.email,m.name FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.status='active' AND o.status='active' AND (m.role IN ('owner','lead','maintainer') OR o.role='owner')`),teams:await all(env,'SELECT id,name FROM gk_teams'),teamMembers:await all(env,'SELECT team_id,member_id FROM gk_team_members'),workFields:await all(env,'SELECT * FROM gk_work_fields WHERE retired_at IS NULL'),importedAssets:new Map(),...sourceMappings as any}
  const checklists = upkeep && selected === 'pms' ? await all(env, 'SELECT id,name FROM gk_checklists ORDER BY name,id') : []
  const statuses = upkeep && selected === 'work' ? (await statusList(env))
    .filter(row => !row.retired_at && (actor.role === 'owner' || row.roles.includes(actor.role)))
    .map(row => ({ id: row.id as string, name: row.label as string })) : []
  const prior = upkeep ? new Map((await all(env, `SELECT p.target_id, j.mapping_version, json_extract(p.record_json,'$.artifactHash') AS hash,
    json_extract(p.record_json,'$.location.artifact') AS filename, json_extract(p.record_json,'$.sourceHash') AS source_hash,
    json_extract(p.record_json,'$.valueHash') AS value_hash
    FROM ik_provenance p JOIN ik_jobs j ON j.id=p.job_id
    WHERE p.destination=? AND j.namespace=? AND p.reversed=0
      AND (p.target_kind=? OR (?='work' AND p.target_kind IN ('open','history')))`, destination, namespace, selected, selected)).map(row => [row.target_id, row])) : new Map()
  const existing = (source: SourceRecord, id: string) => prior.get(nativeId(source.kind, id))
  const catalog=await codeList(env),existingParts=await all(env,'SELECT id,number FROM gk_parts'),seen=new Set<string>(),tags=new Set<string>(),numbers=new Set<string>()
  const rejected:{location:string;reason:string}[]=[],accepted:{sourceId:string;kind:string;targetId:string;native:Record<string,Json>;customValues:Record<string,Json>}[]=[]
  const attention:{location:string;reason:string}[]=[]
  const diagnostics: Diagnostic[] = []
  const retainedColumns = new Map<string, number>()
  const isPreviousExport = (source: SourceRecord, id: string) => {
    const row = existing(source, id)
    return row && (row.mapping_version !== mappingVersion || row.hash !== hash || row.filename !== file.filename)
  }
  const assetOnlyIds = upkeep ? new Map((await all<{source_id: string; id: string}>(env,
    "SELECT source_id,id FROM gk_spreadsheet_rows WHERE kind=?",UPKEEP_ASSETS)).map(row=>[row.source_id,row.id])) : new Map<string,string>()
  const resolveAsset = (reference: string, sourceId: string, assets = context.assets) => resolveUpkeepAsset(reference,
    Object.hasOwn(context.assetMapping, reference) ? context.assetMapping[reference] : undefined,
    sourceId ? assetOnlyIds.get(sourceId) ?? nativeId('assets', sourceId) : undefined, assets)
  const assetParents = new Map(context.assets.map(asset => [asset.id, asset]))
  const extra=new Map<string,{native:Record<string,Json>;customValues:Record<string,Json>}|GasketError>()
  for(const source of records)if(source.kind==='locations'||source.kind==='pms'){
    const mapped = mappedRows.get(source.sourceId)
    const cells = { ...(mapped?.cells ?? source.payload as Record<string,string>) }
    if (upkeep && isPreviousExport(source, cells['Source ID'])) continue
    try {
      mapped?.validate(cells)
      const asset = cells['Asset ID']
      const assetMapping = mapped && asset ? { [asset]: resolveAsset(asset, mapped.assetSourceId) } : sourceMappings.assetMapping
      if (upkeep) {
        const checklist = cells.Checklist
        cells.Checklist = (Object.hasOwn(sourceMappings.checklistMapping, checklist) ? sourceMappings.checklistMapping[checklist] : undefined) || checklist || defaultChecklist
        insist(cells.Checklist, 'Choose a Gasket checklist for this UpKeep PM')
        const matches = checklists.filter(row => row.id === cells.Checklist || row.name.toLowerCase() === cells.Checklist.toLowerCase())
        insist(matches.length === 1, `Unresolved UpKeep checklist: ${cells.Checklist}`)
        cells.Checklist = matches[0].id
      }
      if (source.kind === 'pms' && cells['First due']) {
        const firstDue = dateValue(cells['First due'],dateFormat,actor.zone)?.slice(0,10) ?? cells['First due']
        cells['First due'] = firstDue
        if (upkeep && cells['Month day'] && cells['Has next due'] === 'no' && isDate(firstDue)) {
          const day = Input.of({ monthDay: cells['Month day'] }).integer('monthDay', { min: 1, max: 31 })!
          const inMonth = addMonths(firstDue, 0, day)
          cells['First due'] = inMonth < firstDue ? addMonths(firstDue, 1, day) : inMonth
        }
      }
      extra.set(source.sourceId, await mapExtra(env, actor, source.kind, cells, assetMapping, sourceMappings.userMapping, sourceMappings.teamMapping, customMapping, upkeep))
    } catch(error) {
      if (!(error instanceof GasketError)) throw error
      extra.set(source.sourceId, error)
    }
  }
  const mapSource = (source: SourceRecord) => {
    const original = source.payload as Record<string,string>, mapped = mappedRows.get(source.sourceId)
    const cells=mapped?.cells??original,table=tables.find(t=>t.name===source.location.pointer)!,read=columns(Object.keys(cells)),get=(key:string)=>read.get(Object.values(cells),key),sourceId=get('Source ID')
    const location = `${table.name} row ${source.location.row}${upkeep && sourceId ? ` · ${sourceId}` : ''}`
    try{
      insist(sourceId&&sourceId.length<=160,'A unique Source ID is required')
      const key=`${source.kind}:${sourceId}`;insist(!seen.has(key),'Duplicate Source ID');seen.add(key)
      if (upkeep && source.kind === 'assets' && assetOnlyIds.has(sourceId)) {
        attention.push({ location, reason: 'Already moved in from UpKeep' })
        return { effects: [] }
      }
      if (upkeep && isPreviousExport(source, sourceId)) {
        insist(existing(source, sourceId)?.source_hash === source.payloadHash, 'This UpKeep source ID was already imported with different values')
        attention.push({ location, reason: 'Already moved in from UpKeep' })
        return { effects: [] }
      }
      if (source.kind === 'assets' || source.kind === 'work') mapped?.validate(cells)
      let kind:string=source.kind,native:Record<string,Json>,customValues:Record<string,Json>={}
      if(kind==='locations'||kind==='pms'){const result=extra.get(source.sourceId)!;if(result instanceof GasketError)throw result;({native,customValues}=result)}
      else if(kind==='work'){
        const asset = cells['Asset ID']
        const work = mapped ? { ...cells } : cells
        if (mapped && asset) work['Asset ID'] = resolveAsset(asset, mapped.assetSourceId)
        const hold = mapped?.holdStatus
        let waitingStatus: string | null = null
        if (hold) {
          const target = sourceMappings.statusMapping[hold]
          const matches = statuses.filter(status => target ? status.id === target : status.name.toLowerCase() === hold.toLowerCase())
          insist(matches.length === 1, `Unresolved UpKeep waiting status: ${hold}`)
          waitingStatus = matches[0].id
          work.Status = 'open'
        }
        ;({kind,native,customValues}=mapWorkRow(work,upkeep ? { ...context, assetMapping: {} } : context, label, original))
        if (mapped) {
          if (kind === 'open') native.waiting_status = waitingStatus
          for (const field of context.workFields) mapped.use(`Custom: ${field.label}`, field.label)
        }
      }
      else if(kind==='assets'){
        const tag=get('Tag')||sourceId,name=get('Name'),location=get('Location'),id=nativeId(kind,sourceId)
        insist(name&&name.length<=160&&location&&location.length<=160&&tag.length<=80,'Name, tag and location are required within register bounds')
        insist(!tags.has(tag.toLowerCase())&&!context.assets.some(a=>a.tag.toLowerCase()===tag.toLowerCase()&&a.id!==id),'Asset tag already used')
        const criticality=matchCode(catalog,'criticality',get('Criticality')||'normal');insist(criticality,'Unknown criticality')
        const category=get('Category')||null;customValues=table.custom!.values(original,category)
        native={tag,name,serial:get('Serial')||null,location,custodian:null,category,criticality:criticality.key,notes:get('Notes')||null}
        if (mapped) {
          const parentRef = cells.Parent
          const parent = parentRef ? assetParents.get(resolveAsset(parentRef, mapped.parentSourceId, [...assetParents.values()])) : undefined
          const level = (cells.Level.toLowerCase() || (parent && holds(parent.level, 'component') && !holds(parent.level, 'machine') ? 'component' : 'machine')) as Level
          insist(LEVELS.includes(level), `Unknown asset level: ${cells.Level}`)
          insist(!parent || (parent.id !== id && holds(parent.level, level)), 'The UpKeep asset parent must be above this asset in the Gasket hierarchy')
          const model = Input.of({ model: cells.Model }).text('model', { optional: true, max: 120 }) || null
          Object.assign(native, { model, level, parent_id: parent?.id ?? null })
          if (!assetParents.has(id)) assetParents.set(id, { id, tag, name, level })
        }
        tags.add(tag.toLowerCase())
        context.importedAssets.set(sourceId,id)
      }else{
        const number=get('Number')||sourceId,name=get('Name'),unit=get('Unit'),id=genericId(kind,sourceId),category=get('Category')||null
        insist(name&&name.length<=160&&number.length<=80&&unit&&unit.length<=20,'Name, number and explicit unit are required')
        insist(!numbers.has(number.toLowerCase())&&!existingParts.some(p=>p.number.toLowerCase()===number.toLowerCase()&&p.id!==id),'Part number already used');numbers.add(number.toLowerCase())
        customValues=table.custom!.values(cells,category)
        native={number,name,unit,category,minimumMilli:toMilli(get('Minimum')||'0','minimum',{allowZero:true}),location:get('Location')||null,openingMilli:toMilli(get('Quantity')||'0','quantity',{allowZero:true})}
      }
      const value = { native, customValues, sourceId, source: original }
      const previous = upkeep ? existing(source, sourceId) : undefined
      if (previous) insist(previous.value_hash === sha256(canonicalJson(value)), 'This UpKeep source ID was already imported with a different mapping')
      if (mapped) {
        const customColumns = table.custom?.preview.columns.filter(column => column.fieldId && Object.hasOwn(customValues, column.fieldId)).map(column => column.column) ?? []
        for (const field of mapped.originalOnly()) {
          if (!customColumns.includes(field)) retainedColumns.set(field, (retainedColumns.get(field) ?? 0) + 1)
        }
      }
      const targetId=nativeId(upkeep ? source.kind : kind,sourceId);accepted.push({sourceId,kind,targetId,native,customValues})
      if(kind==='history'&&get('Assignee')&&!context.members.some(m=>[m.id,m.name,m.email].includes(get('Assignee'))))attention.push({location,reason:'Historical assignee retained as source text; no account or notification is created.'})
      return {effects:[{targetKind:kind,targetId,value}]}
    }catch(error){if(!(error instanceof GasketError))throw error;rejected.push({location,reason:error.code});return {effects:[],rejection:error.code}}
  }
  const outcomes = new Map<string, ReturnType<typeof mapSource>>()
  const applicable = upkeep ? records.filter(source => {
    const outcome = mapSource(source)
    if (outcome.effects.length) {
      outcomes.set(source.sourceId, outcome)
      return true
    }
    diagnostics.push({ severity: outcome.rejection ? 'error' : 'warning', code: outcome.rejection ? 'REJECTED' : 'ALREADY_IMPORTED',
      message: outcome.rejection ?? 'Already moved in from UpKeep', kind: source.kind, sourceId: source.sourceId, location: source.location })
    return false
  }) : records
  const fieldCoverage = [...retainedColumns].map(([field, rows]) => ({ field, rows }))
  for (const { field, rows } of fieldCoverage) {
    diagnostics.push({ severity: 'warning', code: 'UPKEEP_SOURCE_ONLY', field,
      message: `${field} is retained in the source only for ${rows} accepted row(s).` })
  }
  const importContext = genericContext(env, actor, provider)
  const plan=await planD1Import({artifacts:[{name:file.filename,sha256:hash,size:file.bytes.length,original:{status:'available',base64:encoded}}],records:applicable,diagnostics},
    {version:mappingVersion,map: upkeep ? source => outcomes.get(source.sourceId)! : mapSource},importContext)
  const cellsFor = (source: SourceRecord) => mappedRows.get(source.sourceId)?.cells ?? source.payload as Record<string, string>
  const linked = records.filter(r => r.kind === 'work' || r.kind === 'pms')
  const assigned = linked.filter(r => r.kind === 'pms' || !/^(completed|closed|done)$/i.test(columns(Object.keys(cellsFor(r))).get(Object.values(cellsFor(r)), 'Status')))
  const linkValues = (rows: SourceRecord[], key: string) => [...new Set(rows.map(r => cellsFor(r)[key]).filter(Boolean))]
  const counts = upkeep ? { ...plan.counts, input: records.length, rejected: rejected.length, unmapped: records.length - applicable.length - rejected.length } : plan.counts
  return {plan, importContext, preview:{provider,label,sourceSha256:hash,fingerprint:plan.fingerprint,counts,accepted,rejected,attention,fieldCoverage,carry,
    mappings:{assets:context.assets,users:context.members,teams:context.teams,checklists,statuses,sources:{assets:[...new Set([...linkValues(linked,'Asset ID'),...linkValues(records.filter(r=>upkeep&&r.kind==='assets'),'Parent')])],users:linkValues(assigned,'Assignee'),teams:linkValues(assigned,'Team'),checklists:linkValues(linked.filter(r=>r.kind==='pms'),'Checklist'),
      locations:[...new Set([...mappedRows.values()].map(row => row.locationSourceId).filter(Boolean))],
      statuses:[...new Set([...mappedRows.values()].map(row => row.holdStatus).filter(Boolean))]}},
    customMapping:tables.flatMap(t=>t.custom?[{entity:t.kind,...t.custom.preview}]:[]),
    gaps:upkeep?UPKEEP_SCOPE:['Locations require an existing authenticated portal. PMs use existing assets and checklists; import register records first. Historical consumption is retained as source text and never executes stock movements. Units are retained explicitly, with no inferred conversion.']}}
}
async function buildUpkeepAssets(env:Bindings,actor:Actor,input:Input){
  requireCapability(actor,'import.run')
  const dateFormat='MDY'
  const selected=UPKEEP_ASSETS
  let file
  if(input.has('spreadsheet_b64')){
    const encoded=input.text('spreadsheet_b64',{max:14_000_000});insist(/^[A-Za-z0-9+/]*={0,2}$/.test(encoded),'invalid_base64')
    file={filename:input.text('spreadsheet_name',{max:200}),bytes:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}
  }else file=await input.file('spreadsheet',{maxBytes:10_000_000})
  insist(file,'missing_spreadsheet')
  const {filename}=file
  const {namespace,mappingVersion}=providers.spreadsheet
  insist(/\.csv$/i.test(filename),'Choose the UpKeep Assets CSV export')
  const sheets=await readSpreadsheet(file.bytes,filename),hash=await sha256Hex(file.bytes)
  const encoded=btoa(Array.from(file.bytes,b=>String.fromCharCode(b)).join(''))
  const carry:Record<string,string>={entity:selected,dateFormat,spreadsheet_b64:encoded,spreadsheet_name:file.filename}
  const customMapping=mappingObject(input.has('customMapping')?input.json('customMapping'):undefined)
  const customColumns=input.list('customColumn',{keepEmpty:true}),customIds=input.list('customField',{keepEmpty:true})
  insist(customColumns.length===customIds.length&&new Set(customColumns).size===customColumns.length,'invalid_custom_mapping')
  customColumns.forEach((column,index)=>{customMapping[column]=customIds[index]})
  carry.customMapping=JSON.stringify(customMapping)
  const tables=await Promise.all(sheets.map(async sheet=>{
    const kind=selected
    const header=sheet.rows[0]??[]
    insist(header.length===new Set(header.map(h=>h.trim().toLowerCase())).size&&!header.some(h=>!h.trim()),'Duplicate or empty column name')
    assetExportColumns(header)
    const custom=await assetCustomMapping(env,Input.of({customMapping}),header,'asset')
    return {...sheet,kind,custom}
  }))
  const records:SourceRecord[]=[],identities=new Set<string>(),extraCells=new Set<number>()
  for(const table of tables)for(const [index,row]of table.rows.slice(1).entries()){
    const cells=Object.fromEntries(table.rows[0].map((name,n)=>[name,row[n]??'']))
    const id=columns(Object.keys(cells)).get(Object.values(cells),'Asset ID')
    const rowNumber=table.rowNumbers?.[index+1]??index+2
    const identity=id?`id:${id}`:`row:${rowNumber}`
    const sourceId=identities.has(identity)?`row:${rowNumber}`:identity
    identities.add(identity)
    if(row.slice(table.rows[0].length).some(cell=>cell.trim()))extraCells.add(rowNumber)
    records.push({namespace,kind:table.kind,sourceId,payload:cells,payloadHash:sha256(canonicalJson(cells)),artifactHash:hash,location:{artifact:file.filename,pointer:table.name,row:rowNumber}})
  }
  const upkeepOrder=orderUpkeepAssets(records,tables[0].rows[0])
  const upkeepParents=new Map<string,{id:string;level:Level}>()
  const upkeepTags=new Map<string,string>()
  for(const asset of await all(env,'SELECT id,tag FROM gk_assets')){
    const tag=String(asset.tag).toLowerCase()
    upkeepTags.set(tag,upkeepTags.has(tag)?'':asset.id)
  }
  const previousUpkeep = new Map<string, { hash: string; filename: string; valueHash: string; level: Level; retired_at: number | null }>()
  {
    const previous = await all<{ target_id: string; hash: string; filename: string; valueHash: string; level: Level; retired_at: number | null }>(env, `SELECT p.target_id, a.level, a.retired_at,
      json_extract(p.record_json, '$.artifactHash') AS hash,
      json_extract(p.record_json, '$.location.artifact') AS filename,
      json_extract(p.record_json, '$.valueHash') AS valueHash
      FROM ik_provenance p JOIN gk_assets a ON a.id=p.target_id
      WHERE p.destination=? AND p.target_kind=? AND p.reversed=0`, destination, UPKEEP_ASSETS)
    for (const row of previous) previousUpkeep.set(row.target_id, row)
  }
  const expandedAssets = new Map((await all<{source_id:string;id:string;level:Level;retired_at:number|null}>(env,
    "SELECT r.source_id,a.id,a.level,a.retired_at FROM gk_spreadsheet_rows r JOIN gk_assets a ON a.id=r.id WHERE r.provider='upkeep' AND r.kind='assets'"
  )).map(row=>[row.source_id,row]))
  const catalog=await codeList(env),tags=new Set<string>()
  const rejected:{location:string;reason:string}[]=[],accepted:{sourceId:string;kind:string;targetId:string;native:Record<string,Json>;customValues:Record<string,Json>}[]=[]
  const attention:{location:string;reason:string}[]=[]
  const sourceOnlyColumns = new Set<string>()
  function mapSource(source: SourceRecord) {
    const cells=source.payload as Record<string,string>,table=tables.find(t=>t.name===source.location.pointer)!,read=columns(Object.keys(cells)),get=(key:string)=>read.get(Object.values(cells),key),sourceId=get('Asset ID')
    try{
      insist(sourceId&&sourceId.length<=160,'An UpKeep Asset ID of at most 160 characters is required')
      const row=source.location.row!, previous=upkeepOrder.duplicates.get(row)
      insist(!previous,`Duplicate UpKeep Asset ID (first seen on row ${previous})`)
      insist(!upkeepOrder.cycles.has(row),'UpKeep parent chain contains a cycle')
      insist(!extraCells.has(row),'Row has values beyond the CSV header')
      const expanded = expandedAssets.get(sourceId)
      if (expanded) {
        if (!expanded.retired_at) upkeepParents.set(sourceId,expanded)
        const reason = `UpKeep asset ${sourceId} is already imported. This row will be left unchanged.`
        attention.push({location:`CSV row ${row}`,reason})
        return {effects:[],unmapped:[{reason}]}
      }
      const parent = upkeepOrder.parents.get(row)
      const value=mapUpkeepAsset(get,actor.today,parent ? upkeepParents.get(parent.id) : undefined,parent?.label)
      const targetId=genericId(UPKEEP_ASSETS,sourceId), tag=value.tag.toLowerCase()
      const criticality=matchCode(catalog,'criticality','normal');insist(criticality,'No active Normal criticality')
      const native={...value,criticality:criticality.key},customValues=table.custom!.values(cells,value.category)
      const importedValue = {native,customValues,sourceId,source:cells}
      const prior = previousUpkeep.get(targetId)
      if (prior) {
        insist(prior.valueHash === sha256(canonicalJson(importedValue)), 'This UpKeep Asset ID was already imported with different values. Review changes on the existing asset.')
        if (prior.hash !== hash || prior.filename !== filename) {
          if (!prior.retired_at) upkeepParents.set(sourceId,{id:targetId,level:prior.level})
          const reason = `UpKeep asset ${sourceId} is already imported. This row will be left unchanged.`
          attention.push({location:`CSV row ${row}`,reason})
          return {effects:[],unmapped:[{reason}]}
        }
      }
      insist(!tags.has(tag)&&(!upkeepTags.has(tag)||upkeepTags.get(tag)===targetId),'Asset tag already used')
      tags.add(tag)
      upkeepParents.set(sourceId,{id:targetId,level:value.level})
      accepted.push({sourceId,kind:UPKEEP_ASSETS,targetId,native,customValues})
      for (const {column, fieldId} of table.custom!.preview.columns) {
        const key = columnKey(column)
        if (cells[column]?.trim() && !upkeepMappedColumns.has(key)
          && !(key === 'location' && !get('Location Name')) && !Object.hasOwn(customValues, fieldId)) sourceOnlyColumns.add(column)
      }
      const status=get('Status')
      if(status&&!/^(operational|online)$/i.test(status))attention.push({location:`CSV row ${row}`,reason:`UpKeep status “${status}” is in the notes. Review the asset’s operating state in Gasket.`})
      return {effects:[{targetKind:UPKEEP_ASSETS,targetId,value:importedValue}]}
    }catch(error){if(!(error instanceof GasketError))throw error;rejected.push({location:`${table.name} row ${source.location.row}`,reason:error.code});return {effects:[],rejection:error.code}}
  }
  const reviewedUpkeep = new Map<number, ReturnType<typeof mapSource>>()
  const plannedRecords = upkeepOrder.records.map(source => {
    const row = source.location.row!, mapped = mapSource(source)
    reviewedUpkeep.set(row, mapped)
    // The kit records even no-effect entries. Only a native effect may claim an asset's source ID.
    return mapped.effects.length ? source : {...source,sourceId:`review:${sha256(canonicalJson([filename, hash, row, mapped]))}`}
  })
  const importContext=genericContext(env,actor)
  const plan=await planD1Import({artifacts:[{name:file.filename,sha256:hash,size:file.bytes.length,original:{status:'available',base64:encoded}}],records:plannedRecords,diagnostics:[]},{version:mappingVersion,map:source=>reviewedUpkeep.get(source.location.row!)!},importContext)
  const upkeepReview = {sourceSha256:hash,sourceOnlyColumns:[...sourceOnlyColumns].sort()}
  return {plan,importContext,preview:{provider:'spreadsheet' as const,fingerprint:plan.fingerprint,counts:plan.counts,accepted,rejected,attention,carry,upkeepReview,fieldCoverage:[],customMapping:tables.map(t=>({entity:t.kind,...t.custom.preview})),gaps:UPKEEP_GAPS}}
}

function build(env: Bindings, actor: Actor, input: Input) {
  return input.text('entity',{max:13}) === UPKEEP_ASSETS ? buildUpkeepAssets(env,actor,input) : buildSpreadsheet(env,actor,input)
}
export async function previewUpkeepAssets(env:Bindings,actor:Actor,input:Input){
  insist(input.text('entity',{max:13})===UPKEEP_ASSETS,'invalid_entity')
  return (await buildUpkeepAssets(env,actor,input)).preview
}
export async function previewSpreadsheet(env:Bindings,actor:Actor,input:Input){return (await buildSpreadsheet(env,actor,input)).preview}
export async function previewGeneric(env:Bindings,actor:Actor,input:Input){return (await build(env,actor,input)).preview}
export async function applyGeneric(env:Bindings,actor:Actor,input:Input){
  const {plan,preview,importContext}=await build(env,actor,input),reviewed=input.text('fingerprint',{max:100});insist(reviewed===plan.fingerprint,'reviewed_fingerprint_changed',409)
  if (preview.provider === 'upkeep') insist(preview.accepted.length > 0, 'no_accepted_rows', 409)
  const undone=(await one(env,"SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND fingerprint=? AND state IN ('undone','rolled_back')",destination,reviewed))!.n
  const context={...importContext,reviewedFingerprint:reviewed,...undone?{operationKey:`${reviewed}:${undone}`}:{}}
  const job=await createD1ImportJob(plan,context)
  await commit(env,[stmt(env,'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES(?,?,?)',job.id,JSON.stringify({fingerprint:reviewed,filename:preview.carry.spreadsheet_name,entity:preview.carry.entity,rejected:preview.rejected,attention:preview.attention,fieldCoverage:preview.fieldCoverage,gaps:preview.gaps,...('upkeepReview' in preview ? {upkeepReview:preview.upkeepReview} : {})}),now())],[])
  const result=await applyD1ImportBatches(job.id,context)
  if(!await one(env,"SELECT 1 FROM gk_audit WHERE action='import.apply' AND subject=?",job.id))await commit(env,[],{actor:actor.id,action:'import.apply',subject:job.id,detail:{kit:preview.carry.entity===UPKEEP_ASSETS?'upkeep':preview.provider,fingerprint:reviewed,counts:plan.counts}})
  return {job:job.id,state:result.state}
}
export async function genericAction(env:Bindings,actor:Actor,input:Input){
  requireCapability(actor,'import.run');const id=input.text('job',{max:100}),action=input.text('action',{max:10})
  insist(action==='resume'||action==='undo','invalid_action')
  const job = await one(env,'SELECT namespace,mapping_version FROM ik_jobs WHERE id=? AND destination=?',id,destination)
  insist(job && isProvider(job.namespace),'import_job_not_found',404)
  const context = genericContext(env,actor,job.namespace,job.mapping_version)
  const result=action==='resume'?await resumeD1Import(id,context):await undoD1Import(id,context)
  return {job:id,state:result.state}
}
export async function genericJobs(env:Bindings,actor:Actor){requireCapability(actor,'import.run');return {jobs:await all(env,"SELECT j.id,j.state,j.checkpoint,j.total,j.error,j.namespace AS provider,json_extract(q.reviewed_json,'$.filename') AS filename,json_extract(q.reviewed_json,'$.entity') AS entity FROM ik_jobs j JOIN gk_import_quality q ON q.job_id=j.id WHERE j.destination=? AND j.namespace IN ('spreadsheet','upkeep') ORDER BY q.recorded_at DESC,j.rowid DESC",destination)}}
export async function genericReconciliation(env:Bindings,actor:Actor,id:string,url:URL){
  requireCapability(actor,'import.run')
  const job = await one(env,'SELECT j.namespace,j.mapping_version,q.reviewed_json FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id WHERE j.id=? AND j.destination=?',id,destination)
  insist(job && isProvider(job.namespace),'import_job_not_found',404)
  const after=Number(url.searchParams.get('after')??0);insist(Number.isSafeInteger(after)&&after>=0,'invalid_after')
  const rows=await all(env,'SELECT ordinal,target_kind,target_id FROM ik_provenance WHERE job_id=? AND reversed=0 AND ordinal>=? ORDER BY ordinal,effect_ordinal LIMIT 100',id,after)
  const targets=genericTargets(actor.id,job.namespace,job.mapping_version),values=[]
  for(const row of rows){const current=await targets.read(env.DB as never,destination,row.target_kind,row.target_id);values.push({ordinal:row.ordinal,targetId:row.target_id,kind:row.target_kind,value:current?.value??null})}
  const review=job.reviewed_json ? JSON.parse(job.reviewed_json) : null
  return {rows:values,next:rows.length===100?rows.at(-1)!.ordinal+1:null,...(review?.entity===UPKEEP_ASSETS?{review}:{})}
}
