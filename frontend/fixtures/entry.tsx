import {openPlatform} from '../src/account/platformEntry'

void openPlatform(async () => {
  const {default:App} = await import('./App')
  await Promise.all([import('@xyflow/react/style.css'),import('./app.css')])
  return <App/>
})
