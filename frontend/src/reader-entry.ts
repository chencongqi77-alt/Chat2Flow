import {openPlatform} from './account/platformEntry'

void openPlatform(async () => {
  await import('/web/style.css')
  const template = document.getElementById('reader-markup') as HTMLTemplateElement
  template.replaceWith(template.content)
  await import('../upstream/reader.js')
  await import('./explore/readerShell')
})
