import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { showInstant } from '../dates'
import { OFFLINE_HOURS, offlineDevices } from '../offline-work'
import { card, field, form, h, hidden, table } from './html'
import { page } from './shell'

export async function devicesPage(env: Bindings, actor: Actor, url: URL) {
  const devices = await offlineDevices(env, actor)
  return page(env, 'Devices', actor, h`<h1>Devices</h1>
    <p class="gk-lede">Enroll browsers you use for maintenance work. ${actor.role === 'owner' ? 'You can revoke any enrolled browser at this company.' : 'You can revoke your enrolled browsers.'}</p>
    ${card('This browser', devices.some(device => device.current)
      ? h`<p>This sign-in is enrolled.</p>`
      : h`<form class="gk-form" data-offline-enroll>${field('Device name', 'name', { attrs: 'maxlength="80"' })}
      <div class="gk-actions"><button type="submit">Enroll this browser</button></div><p role="status"></p></form>`)}
    ${devices.length ? table(['Device', 'Person', 'Enrolled', 'Status', ''], devices.map(device => [
      h`${device.name}${device.current ? h` <span class="gk-sub">This browser</span>` : ''}`, device.member,
      showInstant(device.enrolled_at, actor.zone), device.state,
      device.state === 'Enrolled' ? form('offline.device.revoke', '/app/settings/devices', hidden('device', device.id), 'Revoke device', { secondary: true, layout: 'gk-inline' }) : '',
    ]), 'Enrolled devices') : ''}
    ${card('Offline access', h`<p>Downloads expire after ${OFFLINE_HOURS} hours at most. Sign-out clears downloaded work and unsynced changes from this browser. Revocation signs out the selected browser and locks its downloads when it reconnects. Accepted work stays on the server.</p>`)}
  `, { url, script: '/offline-work.js' })
}
