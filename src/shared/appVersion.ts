// User-facing LingHue version (three components, plus a fourth for internal tests).
//
// npm/electron-builder only accept SemVer (`0.5.0`), so the internal-test
// component lives here and in package.json's `linghueVersion` field while the
// package `version` stays three-part for the installer/updater toolchain.
export const APP_VERSION = '0.6.4';
