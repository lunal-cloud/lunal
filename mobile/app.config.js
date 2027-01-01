const { existsSync } = require('node:fs')
const { resolve } = require('node:path')

/*
 * app.json, plus Firebase's google-services.json, which Android notifications
 * need. It isn't in the repo, as it names our own Firebase project: EAS Build
 * has it as a file (the GOOGLE_SERVICES_JSON variable), and for a build on
 * your computer it goes beside this file. Without it the app builds and runs,
 * with no notifications on Android.
 */
module.exports = ({ config }) => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON || resolve(__dirname, 'google-services.json')
  return existsSync(googleServicesFile) ? { ...config, android: { ...config.android, googleServicesFile } } : config
}
