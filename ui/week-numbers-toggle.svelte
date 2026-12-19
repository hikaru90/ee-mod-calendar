<script lang="ts">
  import { m } from '../m'
  import SettingSwitch from './setting-switch.svelte'
  /**
   * The calendar's "Week numbers" setting (Contribute 9ae58a4e). A row in Settings › View, inside its
   * form: a click posts the opposite of what is shown (`weekNumbers=on|off`), saved for the person.
   */
  let { on }: { on: boolean } = $props()
</script>

<SettingSwitch
  {on}
  name="weekNumbers"
  label={m.calendar_week_numbers()}
  hint={m.calendar_week_numbers_hint()}
  ariaLabel={m.calendar_week_numbers_show()}
  testid="calendar-week-numbers"
/>
