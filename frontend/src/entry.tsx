import {openPlatform} from './account/platformEntry'

void openPlatform(async () => {
  const {default:Application} = await import('./Application')
  return <Application/>
})
