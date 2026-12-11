import { describe, expect, it } from 'vitest'
import { buildNewWorkspaceLaunchSpec } from './new-workspace-launch'

describe('buildNewWorkspaceLaunchSpec', () => {
  it('keeps the app entry and safe flags for unpackaged runs while dropping debug switches', () => {
    expect(
      buildNewWorkspaceLaunchSpec({
        isPackaged: false,
        platform: 'linux',
        execPath: '/usr/bin/electron',
        argv: [
          '/usr/bin/electron',
          '--inspect=0',
          './out/main/index.js',
          '--remote-debugging-port=9222',
          '--user-data-dir=/tmp/data',
          '--mute-audio'
        ],
        appPath: '/repo',
        env: {},
        userDataDir: '/tmp/data',
        muteAudio: true
      })
    ).toEqual({
      command: '/usr/bin/electron',
      args: ['./out/main/index.js', '--user-data-dir=/tmp/data', '--mute-audio', '--new-workspace']
    })
  })

  it('uses APPIMAGE for packaged Linux AppImage runs', () => {
    expect(
      buildNewWorkspaceLaunchSpec({
        isPackaged: true,
        platform: 'linux',
        execPath: '/tmp/.mount_hatfield/hatfield-360',
        argv: ['/tmp/.mount_hatfield/hatfield-360'],
        appPath: '/tmp/.mount_hatfield/resources/app.asar',
        env: {
          APPIMAGE: '/home/user/Hatfield-360.AppImage',
          APPDIR: '/tmp/.mount_hatfield'
        }
      })
    ).toEqual({
      command: '/home/user/Hatfield-360.AppImage',
      args: ['--new-workspace']
    })
  })

  it('preserves --appimage-extract-and-run when an AppImage was launched without FUSE', () => {
    expect(
      buildNewWorkspaceLaunchSpec({
        isPackaged: true,
        platform: 'linux',
        execPath: '/tmp/appimage_extracted_1234567890abcdef/hatfield-360',
        argv: ['/tmp/appimage_extracted_1234567890abcdef/hatfield-360'],
        appPath: '/tmp/appimage_extracted_1234567890abcdef/resources/app.asar',
        env: {
          APPIMAGE: '/home/user/Hatfield-360.AppImage',
          APPDIR: '/tmp/appimage_extracted_1234567890abcdef'
        }
      })
    ).toEqual({
      command: '/home/user/Hatfield-360.AppImage',
      args: ['--appimage-extract-and-run', '--new-workspace']
    })
  })

  it('preserves --appimage-extract-and-run when APPIMAGE_EXTRACT_AND_RUN=1 is set', () => {
    expect(
      buildNewWorkspaceLaunchSpec({
        isPackaged: true,
        platform: 'linux',
        execPath: '/tmp/custom-extract/hatfield-360',
        argv: ['/tmp/custom-extract/hatfield-360'],
        appPath: '/tmp/custom-extract/resources/app.asar',
        env: {
          APPIMAGE: '/home/user/Hatfield-360.AppImage',
          APPIMAGE_EXTRACT_AND_RUN: '1'
        }
      })
    ).toEqual({
      command: '/home/user/Hatfield-360.AppImage',
      args: ['--appimage-extract-and-run', '--new-workspace']
    })
  })

  it('uses execPath directly for packaged macOS runs', () => {
    expect(
      buildNewWorkspaceLaunchSpec({
        isPackaged: true,
        platform: 'darwin',
        execPath: '/Applications/Hatfield 360.app/Contents/MacOS/Hatfield 360',
        argv: ['/Applications/Hatfield 360.app/Contents/MacOS/Hatfield 360'],
        appPath: '/Applications/Hatfield 360.app/Contents/Resources/app.asar',
        env: { APPIMAGE: '/ignored-on-macos' }
      })
    ).toEqual({
      command: '/Applications/Hatfield 360.app/Contents/MacOS/Hatfield 360',
      args: ['--new-workspace']
    })
  })
})
