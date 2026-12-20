<script lang="ts">
  import { enhance, resolve, page, ErrorNotice, Button } from 'eigen-sdk/official/ui'
  import type { ShownError } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * Google / Microsoft calendar sync (plan/calendar.md K5/K6), Settings › Connected calendars: per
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

<section class="grid gap-3" data-testid="calendar-sync">
  <p class="text-xs text-muted-foreground">{m.calendar_sync_hint()}</p>
  {#if connected === 'google' || connected === 'microsoft'}
    <p class="text-xs" role="status">{m.calendar_sync_connected_now({ provider: name[connected]() })}</p>
  {/if}
  <div class="divide-y divide-border rounded-md border border-border">
    {#each providers as p (p.provider)}
      {@const c = connections.find((x) => x.provider === p.provider)}
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3" data-testid={`calendar-sync-${p.provider}`}>
        <div class="min-w-0">
          <p class="text-sm font-medium">
            {name[p.provider]()}
            {#if c}
              <span class="ml-1.5 text-xs font-normal {c.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}"
                >{c.status === 'error' ? m.calendar_sync_status_error() : m.calendar_sync_status_active()}</span
              >
            {/if}
          </p>
          {#if c}
            <p class="text-xs text-muted-foreground">
              {#if c.accountEmail}{c.accountEmail} · {/if}{c.lastSyncAt ? m.calendar_sync_last({ when: when(c.lastSyncAt) }) : m.calendar_sync_never()}
            </p>
            {#if c.lastError}<p class="text-xs text-destructive">{c.lastError}</p>{/if}
          {:else if !p.configured}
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
        {#if c}
          <div class="flex shrink-0 gap-1.5">
            <form method="POST" action="?/syncCalendar" use:enhance={keep}>
              <input type="hidden" name="provider" value={p.provider} />
              <Button type="submit" variant="outline">{m.calendar_sync_now()}</Button>
            </form>
            <form method="POST" action="?/disconnectCalendar" use:enhance={keep}>
              <input type="hidden" name="provider" value={p.provider} />
              <Button type="submit" variant="ghost">{m.calendar_sync_disconnect()}</Button>
            </form>
          </div>
        {:else if p.configured}
          <form method="POST" action="?/connectCalendar" class="shrink-0">
            <input type="hidden" name="provider" value={p.provider} />
            <Button type="submit" variant="outline">{m.calendar_sync_connect({ provider: name[p.provider]() })}</Button>
          </form>
        {/if}
      </div>
    {/each}
  </div>
  {#if error}<ErrorNotice {...error} class="text-xs" />{/if}
</section>
