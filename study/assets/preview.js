// Expose the same string as systemCopyText, including the full server URL.
function notice(text) {
  let output=document.querySelector('#feedback')
  if(!output){
    output=document.createElement('output')
    output.id='feedback'
    document.body.append(output)
  }
  output.textContent=text
  clearTimeout(output.timer)
  output.timer=setTimeout(()=>output.remove(),3500)
}
document.addEventListener('contextmenu',async event=>{
  const target=event.target.closest('[data-a11y-hint^="Copy • "]')
  if(!target||getSelection().toString())return
  event.preventDefault()
  const text=target.dataset.a11yHint.slice('Copy • '.length)
  try {
    await navigator.clipboard.writeText(text)
    notice('Copied '+text)
  } catch {
    notice('Copy unavailable. Select text in the browser.')
  }
})
