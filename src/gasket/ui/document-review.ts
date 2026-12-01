import type { Bindings } from '../../auth.server'
import { all } from '../core'
import { canonicalSql } from '../part-identity'
import { card, fileField, h } from './html'

export const documentReviewScript = '/purchasing-documents.js'

export function reviewCatalog(env: Bindings, supplierIds: string[]) {
  return all(env, `SELECT i.supplier_id,i.sku,i.unit,i.pack_milli,i.price_cents,${canonicalSql('i.part_id')} AS part_id
    FROM gk_supplier_items i WHERE i.kind='part' AND i.part_id IS NOT NULL AND i.supplier_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(supplierIds))
}

export function documentReview(kind: 'packing slip' | 'invoice', options: unknown) {
  return card(`Read ${kind}`, h`<div data-document-review hidden>
    <p>Choose a photo or PDF. Gasket reads it in this browser. Review the highlighted text and correct the fields before copying them into the draft.</p>
    <template data-review-data>${JSON.stringify(options)}</template>
    ${fileField(`Choose ${kind}`, 'reviewSource', { accept: '.pdf,.png,.jpg,.jpeg', hint: 'English PNG, JPEG or PDF up to five pages and 12 MB. Originals up to 1.5 MB can be attached.' })}
    <p role="status" data-review-status></p>
    <div data-review-result hidden></div>
  </div><noscript><p>Enable JavaScript for local document reading, or enter the draft fields by hand.</p></noscript>`)
}
