const bulkForm = document.querySelector('#work-bulk')
const bulkAction = bulkForm.elements.namedItem('action')
const bulkFields = bulkForm.querySelectorAll('[data-bulk-action]')
const bulkSubmit = bulkForm.querySelector('button[type=submit]')

function updateBulkControls() {
  for (const field of bulkFields) {
    const active = field.dataset.bulkAction === bulkAction.value
    const input = field.querySelector('input, select')
    field.hidden = !active
    input.disabled = !active
    input.required = active
  }
  bulkSubmit.disabled = !bulkForm.querySelector('input[name=selection]:checked')
}

bulkForm.addEventListener('change', updateBulkControls)
window.addEventListener('pageshow', updateBulkControls)
updateBulkControls()
