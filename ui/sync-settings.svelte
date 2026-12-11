<script lang="ts">
  import { enhance } from '$app/forms'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import ErrorNotice from '$lib/components/error-notice.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { ShownError } from '$lib/errors/agent-report'
  import { m } from '$lib/paraglide/messages.js'

  /**
   * Google / Microsoft calendar sync (plan/calendar.md K5/K6) in the calendar's settings: per
   * provider Connect (calendar.connect_start → the provider's sign-in), or the connected account
   * with its status, last sync and error, Sync now (calendar.sync_now) and Disconnect
   * (calendar.disconnect). A provider the company hasn't set up says so with the missing settings.
   */
  type Provider = 'google' | 'microsoft'
  let {
    connections,
    providers,
    connected = null,
    error = null,
  }: {
    connections: Array<{
      provider: Provider
      accountEmail: string | null
      status: 'active' | 'error'
      lastSyncAt: string | null
      lastError: string | null
    }>
    providers: Array<{ provider: Provider; configured: boolean; missing: string[] }>
    connected?: string | null
    error?: ShownError | null
  } = $props()

  const name: Record<Provider, () => string> = {
    google: m.calendar_sync_google,
    microsoft: m.calendar_sync_microsoft,
  }
  const when = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
  const keep = () =>
    async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
      update({ reset: false })
</script>

<section class="grid gap-2" data-testid="calendar-sync">
  <h2 class="text-sm font-semibold">{m.calendar_sync_title()}</h2>
  <p class="text-xs text-muted-foreground">{m.calendar_sync_hint()}</p>
  {#if connected === 'google' || connected === 'microsoft'}
    <p class="text-xs" role="status">{m.calendar_sync_connected_now({ provider: name[connected]() })}</p>
  {/if}
  {#each providers as p (p.provider)}
    {@const c = connections.find((x) => x.provider === p.provider)}
    <div class="grid gap-1 rounded-md border p-2" data-testid={`calendar-sync-${p.provider}`}>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm">{name[p.provider]()}</span>
        {#if c}
          <span class="text-xs {c.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}"
            >{c.status === 'error' ? m.calendar_sync_status_error() : m.calendar_sync_status_active()}</span
          >
        {/if}
      </div>
      {#if c}
        {#if c.accountEmail}<p class="text-xs text-muted-foreground">{c.accountEmail}</p>{/if}
        <p class="text-xs text-muted-foreground">
          {c.lastSyncAt ? m.calendar_sync_last({ when: when(c.lastSyncAt) }) : m.calendar_sync_never()}
        </p>
        {#if c.lastError}<p class="text-xs text-destructive">{c.lastError}</p>{/if}
        <div class="flex flex-wrap gap-2">
          <form method="POST" action="?/syncCalendar" use:enhance={keep}>
            <input type="hidden" name="provider" value={p.provider} />
            <Button type="submit" variant="outline" size="sm">{m.calendar_sync_now()}</Button>
          </form>
          <form method="POST" action="?/disconnectCalendar" use:enhance={keep}>
            <input type="hidden" name="provider" value={p.provider} />
            <Button type="submit" variant="ghost" size="sm">{m.calendar_sync_disconnect()}</Button>
          </form>
        </div>
      {:else if p.configured}
        <form method="POST" action="?/connectCalendar">
          <input type="hidden" name="provider" value={p.provider} />
          <Button type="submit" variant="outline" size="sm"
            >{m.calendar_sync_connect({ provider: name[p.provider]() })}</Button
          >
        </form>
      {:else}
        <!-- Hosted: Cloud's relay is the way and there is no Sign-in apps page; only say it is not reachable now. -->
        {#if page.data.shell?.hosted}
          <p class="text-xs text-muted-foreground" data-testid="calendar-sync-relay-unreachable">{m.oauth_relay_unreachable()}</p>
        {:else}
          <p class="text-xs text-muted-foreground">
            {m.calendar_sync_not_configured()}
            <a class="underline underline-offset-2 hover:text-foreground" href={resolve('/settings/sign-in-apps')}>{m.settings_sign_in_apps_title()}</a>
          </p>
        {/if}
      {/if}
    </div>
  {/each}
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</section>
