import type { Bindings } from '../../auth.server'
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, resumeD1Import, sha256, undoD1Import, type D1ImportContext, type Json, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { capabilitySql, requireCapability, type Actor } from '../actor'
import { all, commit, GasketError, insist, now, one, stmt, sha256Hex } from '../core'
import { Input } from '../input'
import { toMilli } from '../quantity'
import { codeList, matchCode } from '../codes'
import { columnKey, columns } from './csv'
import { assetCustomMapping } from './maintainx-custom'
import { genericTargets } from './generic-target'
import { HEADERS, mapWorkRow, mappingObject, dateValue, type MappingContext, type SheetKind } from './generic-mapping'
import { readSpreadsheet } from './spreadsheet'
import { mapExtra } from './generic-extra'
import { UPKEEP_ASSETS, UPKEEP_GAPS, mapUpkeepAsset, orderUpkeepAssets, upkeepColumns, upkeepMappedColumns } from './upkeep-assets'
import type { Level } from '../hierarchy'

const destination='generic-register',namespace='spreadsheet',mappingVersion='spreadsheet-1'
export const genericId=(kind:string,id:string)=>sha256(`gasket:spreadsheet:${kind}:${id}`)
export const genericContext=(env:Bindings,actor:Actor):D1ImportContext=>({destination,namespace,mappingVersion,storage:{database:env.DB as never,targets:genericTargets(actor.id)},authorization:{principalId:'role:import',predicate:()=>capabilitySql(actor.sessionId,'import.run')},batchSize:20,maxBatches:3})

async function build(env:Bindings,actor:Actor,input:Input){
  requireCapability(actor,'import.run')
  const dateFormat=input.text('dateFormat',{optional:true,max:3})||'MDY';insist(dateFormat==='MDY'||dateFormat==='DMY','invalid_dateFormat')
  const selected=input.text('entity',{max:13}) as SheetKind | typeof UPKEEP_ASSETS
  const upkeep=selected===UPKEEP_ASSETS
  insist(upkeep||Object.hasOwn(HEADERS,selected),'invalid_entity')
  let file
  if(input.has('spreadsheet_b64')){
    const encoded=input.text('spreadsheet_b64',{max:14_000_000});insist(/^[A-Za-z0-9+/]*={0,2}$/.test(encoded),'invalid_base64')
    file={filename:input.text('spreadsheet_name',{max:200}),bytes:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}
  }else file=await input.file('spreadsheet',{maxBytes:10_000_000})
  insist(file,'missing_spreadsheet')
  const {filename}=file
  insist(!upkeep||/\.csv$/i.test(filename),'Choose the UpKeep Assets CSV export')
  const sheets=await readSpreadsheet(file.bytes,filename),hash=await sha256Hex(file.bytes)
  const encoded=btoa(Array.from(file.bytes,b=>String.fromCharCode(b)).join(''))
  const carry:Record<string,string>={entity:selected,dateFormat,spreadsheet_b64:encoded,spreadsheet_name:file.filename}
  const sourceMappings=Object.fromEntries(['assetMapping','userMapping','teamMapping'].map(key=>{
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
    const kind=(sheets.length===1?selected:sheet.name.toLowerCase()) as typeof selected
    insist(upkeep||Object.hasOwn(HEADERS,kind),'Unknown worksheet: use assets, parts, locations, pms or work')
    const header=sheet.rows[0]??[],read=columns(header)
    insist(header.length===new Set(header.map(h=>h.trim().toLowerCase())).size&&!header.some(h=>!h.trim()),'Duplicate or empty column name')
    if(upkeep) upkeepColumns(header)
    else insist(read.has('Source ID'),`${kind}: Source ID column required`)
    const custom=kind==='work'||kind==='pms'?null:await assetCustomMapping(env,Input.of({customMapping}),header,kind==='parts'?'part':kind==='locations'?'location':'asset')
    return {...sheet,kind,custom}
  }))
  const records:SourceRecord[]=[],identities=new Set<string>(),extraCells=new Set<number>()
  for(const table of tables.sort((a,b)=>['locations','assets','parts','pms','work'].indexOf(a.kind)-['locations','assets','parts','pms','work'].indexOf(b.kind)))for(const [index,row]of table.rows.slice(1).entries()){
    const cells=Object.fromEntries(table.rows[0].map((name,n)=>[name,row[n]??'']))
    const id=columns(Object.keys(cells)).get(Object.values(cells),upkeep?'Asset ID':'Source ID')
    const rowNumber=upkeep?(table.rowNumbers?.[index+1]??index+2):index+2
    const identity=upkeep?(id?`id:${id}`:`row:${rowNumber}`):`${table.kind}:${id||`no-id-${rowNumber}`}`
    const sourceId=identities.has(identity)?(upkeep?`row:${rowNumber}`:`${identity}:duplicate-${rowNumber}`):identity
    identities.add(identity)
    if(upkeep&&row.slice(table.rows[0].length).some(cell=>cell.trim()))extraCells.add(rowNumber)
    records.push({namespace,kind:table.kind,sourceId,payload:cells,payloadHash:sha256(canonicalJson(cells)),artifactHash:hash,location:{artifact:file.filename,pointer:table.name,row:rowNumber}})
  }
  const upkeepOrder=upkeep?orderUpkeepAssets(records,tables[0].rows[0]):null
  const upkeepParents=new Map<string,{id:string;level:Level}>()
  const upkeepTags=new Map<string,string>()
  if(upkeep)for(const asset of await all(env,'SELECT id,tag FROM gk_assets')){
    const tag=String(asset.tag).toLowerCase()
    upkeepTags.set(tag,upkeepTags.has(tag)?'':asset.id)
  }
  const previousUpkeep = new Map<string, { hash: string; filename: string; valueHash: string; level: Level; retired_at: number | null }>()
  if (upkeep) {
    const previous = await all<{ target_id: string; hash: string; filename: string; valueHash: string; level: Level; retired_at: number | null }>(env, `SELECT p.target_id, a.level, a.retired_at,
      json_extract(p.record_json, '$.artifactHash') AS hash,
      json_extract(p.record_json, '$.location.artifact') AS filename,
      json_extract(p.record_json, '$.valueHash') AS valueHash
      FROM ik_provenance p JOIN gk_assets a ON a.id=p.target_id
      WHERE p.destination=? AND p.target_kind=? AND p.reversed=0`, destination, UPKEEP_ASSETS)
    for (const row of previous) previousUpkeep.set(row.target_id, row)
  }
  const context:MappingContext={actor,order:dateFormat,assets:await all(env,'SELECT id,tag,name FROM gk_assets WHERE retired_at IS NULL'),members:await all(env,`SELECT m.id,m.email,m.name FROM gk_members m JOIN oa_operators o ON o.id=m.operator_id WHERE m.status='active' AND o.status='active' AND (m.role IN ('owner','lead','maintainer') OR o.role='owner')`),teams:await all(env,'SELECT id,name FROM gk_teams'),teamMembers:await all(env,'SELECT team_id,member_id FROM gk_team_members'),workFields:await all(env,'SELECT * FROM gk_work_fields WHERE retired_at IS NULL'),importedAssets:new Map(),...sourceMappings as any}
  const catalog=await codeList(env),existingParts=await all(env,'SELECT id,number FROM gk_parts'),seen=new Set<string>(),tags=new Set<string>(),numbers=new Set<string>()
  const rejected:{location:string;reason:string}[]=[],accepted:{sourceId:string;kind:string;targetId:string;native:Record<string,Json>;customValues:Record<string,Json>}[]=[]
  const attention:{location:string;reason:string}[]=[]
  const sourceOnlyColumns = new Set<string>()
  const extra=new Map<string,{native:Record<string,Json>;customValues:Record<string,Json>}|GasketError>()
  for(const source of records)if(source.kind==='locations'||source.kind==='pms'){
    const cells={...source.payload as Record<string,string>}
    if(source.kind==='pms'&&cells['First due'])cells['First due']=dateValue(cells['First due'],dateFormat,actor.zone)?.slice(0,10)??cells['First due']
    try{extra.set(source.sourceId,await mapExtra(env,actor,source.kind,cells,sourceMappings.assetMapping,sourceMappings.userMapping,sourceMappings.teamMapping,customMapping))}catch(error){if(!(error instanceof GasketError))throw error;extra.set(source.sourceId,error)}
  }
  function mapSource(source: SourceRecord) {
    const cells=source.payload as Record<string,string>,table=tables.find(t=>t.name===source.location.pointer)!,read=columns(Object.keys(cells)),get=(key:string)=>read.get(Object.values(cells),key),sourceId=get(upkeep?'Asset ID':'Source ID')
    try{
      insist(sourceId&&sourceId.length<=160,upkeep?'An UpKeep Asset ID of at most 160 characters is required':'A unique Source ID is required')
      if(upkeepOrder){
        const row=source.location.row!, previous=upkeepOrder.duplicates.get(row)
        insist(!previous,`Duplicate UpKeep Asset ID (first seen on row ${previous})`)
        insist(!upkeepOrder.cycles.has(row),'UpKeep parent chain contains a cycle')
        insist(!extraCells.has(row),'Row has values beyond the CSV header')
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
      }
      const key=`${source.kind}:${sourceId}`;insist(!seen.has(key),'Duplicate Source ID');seen.add(key)
      let kind:string=source.kind,native:Record<string,Json>,customValues:Record<string,Json>={}
      if(kind==='locations'||kind==='pms'){const result=extra.get(source.sourceId)!;if(result instanceof GasketError)throw result;({native,customValues}=result)}
      else if(kind==='work')({kind,native,customValues}=mapWorkRow(cells,context))
      else if(kind==='assets'){
        const tag=get('Tag')||sourceId,name=get('Name'),location=get('Location'),id=genericId(kind,sourceId)
        insist(name&&name.length<=160&&location&&location.length<=160&&tag.length<=80,'Name, tag and location are required within register bounds')
        insist(!tags.has(tag.toLowerCase())&&!context.assets.some(a=>a.tag.toLowerCase()===tag.toLowerCase()&&a.id!==id),'Asset tag already used');tags.add(tag.toLowerCase())
        const criticality=matchCode(catalog,'criticality',get('Criticality')||'normal');insist(criticality,'Unknown criticality')
        const category=get('Category')||null;customValues=table.custom!.values(cells,category)
        native={tag,name,serial:get('Serial')||null,location,custodian:null,category,criticality:criticality.key,notes:get('Notes')||null}
        context.importedAssets.set(sourceId,id)
      }else{
        const number=get('Number')||sourceId,name=get('Name'),unit=get('Unit'),id=genericId(kind,sourceId),category=get('Category')||null
        insist(name&&name.length<=160&&number.length<=80&&unit&&unit.length<=20,'Name, number and explicit unit are required')
        insist(!numbers.has(number.toLowerCase())&&!existingParts.some(p=>p.number.toLowerCase()===number.toLowerCase()&&p.id!==id),'Part number already used');numbers.add(number.toLowerCase())
        customValues=table.custom!.values(cells,category)
        native={number,name,unit,category,minimumMilli:toMilli(get('Minimum')||'0','minimum',{allowZero:true}),location:get('Location')||null,openingMilli:toMilli(get('Quantity')||'0','quantity',{allowZero:true})}
      }
      const targetId=genericId(kind,sourceId);accepted.push({sourceId,kind,targetId,native,customValues})
      if(kind==='history'&&get('Assignee')&&!context.members.some(m=>[m.id,m.name,m.email].includes(get('Assignee'))))attention.push({location:`${table.name} row ${source.location.row}`,reason:'Historical assignee retained as source text; no account or notification is created.'})
      return {effects:[{targetKind:kind,targetId,value:{native,customValues,sourceId,source:cells}}]}
    }catch(error){if(!(error instanceof GasketError))throw error;rejected.push({location:`${table.name} row ${source.location.row}`,reason:error.code});return {effects:[],rejection:error.code}}
  }
  const reviewedUpkeep = new Map<number, ReturnType<typeof mapSource>>()
  const plannedRecords = upkeepOrder ? upkeepOrder.records.map(source => {
    const row = source.location.row!, mapped = mapSource(source)
    reviewedUpkeep.set(row, mapped)
    // The kit records even no-effect entries. Only a native effect may claim an asset's source ID.
    return mapped.effects.length ? source : {...source,sourceId:`review:${sha256(canonicalJson([filename, hash, row, mapped]))}`}
  }) : records
  const plan=await planD1Import({artifacts:[{name:file.filename,sha256:hash,size:file.bytes.length,original:{status:'available',base64:encoded}}],records:plannedRecords,diagnostics:[]},{version:mappingVersion,map:source=>upkeep ? reviewedUpkeep.get(source.location.row!)! : mapSource(source)},genericContext(env,actor))
  const upkeepReview = upkeep ? { sourceSha256: hash, sourceOnlyColumns: [...sourceOnlyColumns].sort() } : undefined
  return {plan,preview:{fingerprint:plan.fingerprint,counts:plan.counts,accepted,rejected,attention,carry,upkeepReview,mappings:{assets:context.assets,users:context.members,teams:context.teams,sources:{assets:[...new Set(records.filter(r=>(r.kind==='work'||r.kind==='pms')).map(r=>(r.payload as any)['Asset ID']).filter(Boolean))],users:[...new Set(records.filter(r=>r.kind==='pms'||(r.kind==='work'&&!/^(completed|closed|done)$/i.test(columns(Object.keys(r.payload as object)).get(Object.values(r.payload as object),'Status')))).map(r=>(r.payload as any).Assignee).filter(Boolean))],teams:[...new Set(records.filter(r=>r.kind==='pms'||(r.kind==='work'&&!/^(completed|closed|done)$/i.test(columns(Object.keys(r.payload as object)).get(Object.values(r.payload as object),'Status')))).map(r=>(r.payload as any).Team).filter(Boolean))]}},customMapping:tables.flatMap(t=>t.custom?[{entity:t.kind,...t.custom.preview}]:[]),gaps:upkeep?UPKEEP_GAPS:['Locations require an existing authenticated portal. PMs use existing assets and checklists; import register records first. Historical consumption is retained as source text and never executes stock movements. Units are retained explicitly, with no inferred conversion.']}}
}
export async function previewGeneric(env:Bindings,actor:Actor,input:Input){return (await build(env,actor,input)).preview}
export async function applyGeneric(env:Bindings,actor:Actor,input:Input){
  const {plan,preview}=await build(env,actor,input),reviewed=input.text('fingerprint',{max:100});insist(reviewed===plan.fingerprint,'reviewed_fingerprint_changed',409)
  const undone=(await one(env,"SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND fingerprint=? AND state IN ('undone','rolled_back')",destination,reviewed))!.n
  const context={...genericContext(env,actor),reviewedFingerprint:reviewed,...undone?{operationKey:`${reviewed}:${undone}`}:{}}
  const job=await createD1ImportJob(plan,context)
  await commit(env,[stmt(env,'INSERT OR IGNORE INTO gk_import_quality(job_id,reviewed_json,recorded_at) VALUES(?,?,?)',job.id,JSON.stringify({fingerprint:reviewed,filename:preview.carry.spreadsheet_name,entity:preview.carry.entity,rejected:preview.rejected,attention:preview.attention,gaps:preview.gaps,upkeepReview:preview.upkeepReview}),now())],[])
  const result=await applyD1ImportBatches(job.id,context)
  if(!await one(env,"SELECT 1 FROM gk_audit WHERE action='import.apply' AND subject=?",job.id))await commit(env,[],{actor:actor.id,action:'import.apply',subject:job.id,detail:{kit:preview.carry.entity===UPKEEP_ASSETS?'upkeep':'spreadsheet',fingerprint:reviewed,counts:plan.counts}})
  return {job:job.id,state:result.state}
}
export async function genericAction(env:Bindings,actor:Actor,input:Input){
  requireCapability(actor,'import.run');const id=input.text('job',{max:100}),action=input.text('action',{max:10}),context=genericContext(env,actor)
  insist(action==='resume'||action==='undo','invalid_action')
  const result=action==='resume'?await resumeD1Import(id,context):await undoD1Import(id,context)
  return {job:id,state:result.state}
}
export async function genericJobs(env:Bindings,actor:Actor){requireCapability(actor,'import.run');return {jobs:await all(env,"SELECT j.id,j.state,j.checkpoint,j.total,j.error,json_extract(q.reviewed_json,'$.filename') AS filename,json_extract(q.reviewed_json,'$.entity') AS entity FROM ik_jobs j JOIN gk_import_quality q ON q.job_id=j.id WHERE j.destination=? AND j.namespace=? ORDER BY q.recorded_at DESC,j.rowid DESC",destination,namespace)}}
export async function genericReconciliation(env:Bindings,actor:Actor,id:string,url:URL){
  requireCapability(actor,'import.run')
  const job=await one<{reviewed_json:string|null}>(env,'SELECT q.reviewed_json FROM ik_jobs j LEFT JOIN gk_import_quality q ON q.job_id=j.id WHERE j.id=? AND j.destination=? AND j.namespace=?',id,destination,namespace)
  insist(job,'import_job_not_found',404)
  const review: {entity: string; filename: string; rejected: {location:string; reason:string}[]; attention: {location:string; reason:string}[]; upkeepReview?: {sourceSha256:string; sourceOnlyColumns:string[]}} | null = job.reviewed_json ? JSON.parse(job.reviewed_json) : null
  const after=Number(url.searchParams.get('after')??0);insist(Number.isSafeInteger(after)&&after>=0,'invalid_after')
  const rows=await all(env,'SELECT ordinal,target_kind,target_id FROM ik_provenance WHERE job_id=? AND reversed=0 AND ordinal>=? ORDER BY ordinal,effect_ordinal LIMIT 100',id,after)
  const targets=genericTargets(actor.id),values=[]
  for(const row of rows){const current=await targets.read(env.DB as never,destination,row.target_kind,row.target_id);values.push({ordinal:row.ordinal,targetId:row.target_id,kind:row.target_kind,value:current?.value??null})}
  return {rows:values,next:rows.length===100?rows.at(-1)!.ordinal+1:null,...review?.entity===UPKEEP_ASSETS?{review}:{}}
}
