import type { Locale } from './languages'
const en = {
  printView:'Browser print view', title: 'Controlled print packs', issue: 'Issue print pack', open: 'Open print pack', download: 'Download printable PDF',
  entry: 'Enter paper results', preview: 'Preview paper entry', confirm: 'Accept paper entry', back: 'Back to work',
  warning: 'A printed identifier grants no access. Enter results online while assigned to this work. Ordinary completion, safety and independent review still apply.',
  paper: 'Paper original', performed: 'Work performed at (site time)', performedHint: 'Declare when the work was performed, separately from this online entry.',
  reading: 'Meter reading', roundTime: 'Readings taken at (site time)', roundHint: 'Use the time written on the paper. This time applies to every reading in the pack.',
  result: 'Result', value: 'Value', note: 'Note', pass: 'Pass', attention: 'Needs attention', fail: 'Fail', blank: 'No entry',
  previewHint: 'Preview only. No work results, evidence or follow-ups have been accepted. Review these values and the original before confirming.',
  accepted: 'Paper entry accepted', saved: 'Saved. The server confirmed this submission.', none: 'Nothing was accepted by this request.',
  unconfirmed: 'Check the durable paper-entry receipt before retrying. Reuse the same preview to avoid duplicate effects.',
  stale: 'This pack names an older work version. Issue a new pack from current work before entering results.',
  original: 'Download paper original', issuer: 'Issued by', issued: 'Issued at', work: 'Work', revision: 'Work version', checklist: 'Checklist revision',
  digest: 'Content SHA-256', originalDigest: 'Original SHA-256', entrant: 'Entered by', entered: 'Entered at', receipt: 'Durable receipt',
  limitations: 'Paper entry supports checklist results, meter readings and notes. Record stock, labor, safety attestations and step photos in the workspace.',
  pending: 'Accepted results remain subject to normal completion and independent review.',
  error_access: 'Your current session, membership or assignment does not allow this action.',
  error_stale: 'The work or pack changed. Reload current work and issue a new pack; no paper entry was accepted.',
  error_reused: 'This submission identity already names different content. Reuse the original preview or start a new entry.',
  error_invalid: 'Check the results, performed time and supported paper original. No paper entry was accepted.',
  error_counter: 'The counter reading is out of sequence with its history. Check the reading and the time on the paper.',
  error_generic: 'The paper action could not be confirmed. Inspect its receipt before retrying.',
  page: 'Page', instructions: 'Instructions', notes: 'Results and notes',
} as const
const es: Record<keyof typeof en, string> = {
  printView:'Vista de impresión del navegador',title:'Paquetes de impresión controlados',issue:'Emitir paquete impreso',open:'Abrir paquete impreso',download:'Descargar PDF imprimible',
  entry:'Ingresar resultados en papel',preview:'Vista previa de la entrada',confirm:'Aceptar entrada en papel',back:'Volver al trabajo',
  warning:'El identificador impreso no concede acceso. Ingrese los resultados en línea mientras esté asignado a este trabajo. Se mantienen los requisitos de finalización, seguridad y revisión independiente.',
  paper:'Original en papel',performed:'Trabajo realizado a las (hora del sitio)',performedHint:'Declare cuándo se realizó el trabajo, por separado de esta entrada en línea.',
  reading:'Lectura del medidor',roundTime:'Lecturas tomadas a las (hora del sitio)',roundHint:'Use la hora anotada en el papel. Esta hora corresponde a todas las lecturas del paquete.',
  result:'Resultado',value:'Valor',note:'Nota',pass:'Aprobado',attention:'Requiere atención',fail:'Falló',blank:'Sin entrada',
  previewHint:'Solo vista previa. No se han aceptado resultados, evidencia ni trabajos de seguimiento. Revise estos valores y el original antes de confirmar.',
  accepted:'Entrada en papel aceptada',saved:'Guardado. El servidor confirmó este envío.',none:'Esta solicitud no aceptó ningún dato.',
  unconfirmed:'Consulte el recibo duradero antes de reintentar. Reutilice la misma vista previa para evitar efectos duplicados.',
  stale:'Este paquete corresponde a una versión anterior del trabajo. Emita un paquete nuevo del trabajo actual antes de ingresar resultados.',
  original:'Descargar original en papel',issuer:'Emitido por',issued:'Fecha de emisión',work:'Trabajo',revision:'Versión del trabajo',checklist:'Revisión de la lista',
  digest:'SHA-256 del contenido',originalDigest:'SHA-256 del original',entrant:'Ingresado por',entered:'Fecha de ingreso',receipt:'Recibo duradero',
  limitations:'La entrada en papel admite resultados de listas, lecturas de medidores y notas. Registre existencias, mano de obra, declaraciones de seguridad y fotos de pasos en el espacio de trabajo.',
  pending:'Los resultados aceptados siguen sujetos a la finalización normal y a una revisión independiente.',
  error_access:'Su sesión, membresía o asignación actual no permite esta acción.',
  error_stale:'El trabajo o el paquete cambió. Vuelva a cargar el trabajo actual y emita un paquete nuevo; no se aceptó ninguna entrada en papel.',
  error_reused:'Esta identidad de envío ya corresponde a otro contenido. Reutilice la vista previa original o inicie otra entrada.',
  error_invalid:'Revise los resultados, la hora de realización y el original en papel admitido. No se aceptó ninguna entrada en papel.',
  error_counter:'La lectura del contador no concuerda con su historial. Revise la lectura y la hora anotadas en el papel.',
  error_generic:'No se pudo confirmar la acción en papel. Consulte su recibo antes de reintentar.',
  page:'Página',instructions:'Instrucciones',notes:'Resultados y notas',
}
export type PrintKey = keyof typeof en
export const printText = (locale: Locale) => (key: PrintKey) => (locale === 'es-US' ? es : en)[key]
export function printError(locale: Locale, code: string) {
  const key = /access|forbidden|not_your_work|authentication|not_a_member|save_receipt_not_found/.test(code) ? 'error_access'
    : /stale|pack_mismatch|work_order_not_open/.test(code) ? 'error_stale'
    : /reused|save_already_attempted/.test(code) ? 'error_reused'
    : code === 'meter_went_backwards' ? 'error_counter'
    : /invalid|missing|too_long|file|meter|outcome|step|unexpected|no_checklist|no_asset/.test(code) ? 'error_invalid' : 'error_generic'
  return printText(locale)(key)
}
