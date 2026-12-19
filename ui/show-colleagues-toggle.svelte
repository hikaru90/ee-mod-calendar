<script lang="ts">
  import { m } from '../m'
  import SettingSwitch from './setting-switch.svelte'
  /**
   * The calendar's "Colleagues’ events" setting (cerberus d08fe8dc): their company and busy events
   * read-only in the person’s calendar. A row in Settings › View, inside its form: a click posts the
   * opposite of what is shown (`showColleagues=on|off`), saved for the person on the server.
   */
  let { on }: { on: boolean } = $props()
</script>

<SettingSwitch
  {on}
  name="showColleagues"
  label={m.calendar_show_colleagues()}
  hint={m.calendar_show_colleagues_hint()}
  ariaLabel={m.calendar_show_colleagues_show()}
  testid="calendar-show-colleagues"
/>
