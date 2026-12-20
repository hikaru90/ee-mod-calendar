import type { EventDraft } from '../form'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page, userEvent } from 'vitest/browser'
import { stringify } from 'devalue'
import { eventFormInput, newDraft, NO_REPEAT, proposalDraft } from '../form'
import EventDialog from './event-dialog.svelte'

// An action result as SvelteKit's deserialize reads it (the shared stub returns the raw text); the
// rest of the UI kit is the real one.
vi.mock('eigen-sdk/official/ui', async (importOriginal) => {
  const { parse } = await import('devalue')
  return {
    ...(await importOriginal<typeof import('eigen-sdk/official/ui')>()),
    enhance: () => ({ destroy: () => undefined }),
    deserialize: (text: string) => {
      const r = JSON.parse(text) as { type: string; status: number; data: string }
      return { ...r, data: parse(r.data) }
    },
  }
})

const members = [
  { id: 'ben', name: 'Ben Ode' },
  { id: 'olga', name: 'Olga Owner' },
]
const timeZones = ['Europe/Berlin', 'Europe/London', 'UTC']

/** What the dialog's form would post, read the way the page action reads it. */
function posted() {
  const form = document.querySelector<HTMLFormElement>('[data-testid="event-form"]')
  if (!form) throw new Error('no event form')
  return eventFormInput(new FormData(form))
}

/** Picks one option of a shadcn Select (bits-ui: the trigger is a combobox, its items options). */
async function pick(select: ReturnType<typeof page.getByRole>, option: string) {
  await select.click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

/** Adds a colleague in the guest field (a Popover + Command combobox: colleagues are options). */
async function pickColleague(name: string) {
  await page.getByRole('button', { name: 'Guests', exact: true }).click()
  await page.getByRole('option', { name }).click()
  await userEvent.keyboard('{Escape}')
}

const seriesInstance: EventDraft = {
  ...newDraft({ day: '2026-11-16', time: '10:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
  id: 's1',
  occurrenceStart: '2026-11-16T09:00:00.000Z',
  inSeries: true,
  title: 'Standup',
  endTime: '10:30',
  series: { startDay: '2026-11-02', startTime: '10:00', endDay: '2026-11-02', endTime: '10:30' },
  repeat: { ...NO_REPEAT, freq: 'WEEKLY', days: ['MO'] },
  guests: ['ben'],
}

describe('event-dialog.svelte', () => {
  it('a new event: busy unless chosen otherwise, each choice says what colleagues see', async () => {
    render(EventDialog, {
      open: true,
      draft: newDraft({ day: '2026-11-16', time: '14:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
      members,
      timeZones,
    })
    await expect.element(page.getByRole('heading', { name: 'New event' })).toBeInTheDocument()
    const visibility = page.getByRole('combobox', { name: 'What colleagues see' })
    await expect.element(visibility).toHaveTextContent('Busy')
    await expect.element(page.getByText('Colleagues see “Busy” and the time.')).toBeInTheDocument()
    await pick(visibility, 'Visible to the company')
    await expect.element(page.getByText('Colleagues see the title and time.')).toBeInTheDocument()
    expect(posted().input.visibility).toBe('company')
    await page.getByRole('textbox', { name: 'Title' }).fill('Call with Northwind')
    await pick(visibility, 'Private')
    await expect.element(visibility).toHaveTextContent('Private')
    await expect.element(page.getByText('Colleagues see “Out of office” and the time.')).toBeInTheDocument()
    await pickColleague('Ben Ode')
    await expect.element(page.getByTestId('event-person-chip')).toHaveTextContent('Ben Ode')
    expect(posted()).toEqual({
      id: null,
      occurrenceStart: null,
      proposalId: null,
      withCall: false,
      hadCall: false,
      agenda: [],
      input: {
        title: 'Call with Northwind',
        allDay: false,
        start: '2026-11-16T14:00',
        end: '2026-11-16T15:00',
        timeZone: 'Europe/Berlin',
        location: '',
        notes: '',
        visibility: 'private',
        rrule: null,
        attendees: [{ memberId: 'ben' }],
      },
    })
  })

  it('repeats weekly on the days picked, until a day', async () => {
    render(EventDialog, { open: true, draft: newDraft({ day: '2026-11-16', time: '09:00', timeZone: 'UTC', visibility: 'company' }), members, timeZones })
    await page.getByRole('textbox', { name: 'Title' }).fill('Standup')
    await page.getByRole('checkbox', { name: 'Repeats' }).click()
    // Ticked, it repeats weekly on the start's weekday (the 16th is a Monday); more days are pressed in.
    await expect.element(page.getByRole('combobox', { name: 'Repeat', exact: true })).toHaveTextContent('week')
    await expect.element(page.getByRole('button', { name: 'Monday' })).toHaveAttribute('aria-pressed', 'true')
    await expect.element(page.getByRole('button', { name: 'Thursday' })).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Thursday' }).click()
    await expect.element(page.getByRole('button', { name: 'Thursday' })).toHaveAttribute('aria-pressed', 'true')
    await pick(page.getByRole('combobox', { name: 'Ends' }), 'Ends on')
    await page.getByLabelText('Last day').fill('2026-12-31')
    expect(posted().input.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=20261231')
  })

  it('all day hides the times and sends days', async () => {
    render(EventDialog, { open: true, draft: newDraft({ day: '2026-11-19', time: null, timeZone: 'Europe/Berlin', visibility: 'busy' }), members, timeZones })
    await page.getByRole('textbox', { name: 'Title' }).fill('Away')
    await page.getByRole('checkbox', { name: 'All day' }).click()
    await expect.element(page.getByLabelText('Start time')).not.toBeInTheDocument()
    expect(posted().input).toMatchObject({ allDay: true, start: '2026-11-19', end: '2026-11-19' })
  })

  it('an instance of a repeating event: “this event” changes just it; “all events” shows the series’ time, repeat and guests', async () => {
    render(EventDialog, { open: true, draft: seriesInstance, members, timeZones })
    await expect.element(page.getByRole('radio', { name: 'This event' })).toBeChecked()
    await expect.element(page.getByLabelText('Date')).toHaveValue('2026-11-16')
    expect(page.getByTestId('event-repeat').query()).toBeNull()
    expect(page.getByTestId('event-section-who').query()).toBeNull()
    expect(posted()).toMatchObject({ id: 's1', occurrenceStart: '2026-11-16T09:00:00.000Z' })
    expect(posted().input).not.toHaveProperty('rrule')

    await page.getByRole('radio', { name: 'All events' }).click()
    await expect.element(page.getByLabelText('Date')).toHaveValue('2026-11-02')
    await expect.element(page.getByTestId('event-repeat')).toBeInTheDocument()
    await expect.element(page.getByTestId('event-person-chip')).toHaveTextContent('Ben Ode')
    expect(posted()).toMatchObject({ id: 's1', occurrenceStart: null, input: { start: '2026-11-02T10:00', rrule: 'FREQ=WEEKLY;BYDAY=MO' } })

    // Wish 0c0b55be: the choice goes back and forth.
    await page.getByRole('radio', { name: 'This event' }).click()
    await expect.element(page.getByRole('radio', { name: 'This event' })).toBeChecked()
    await expect.element(page.getByLabelText('Date')).toHaveValue('2026-11-16')
    expect(page.getByTestId('event-repeat').query()).toBeNull()
  })

  it('deleting asks first, and names what goes', async () => {
    render(EventDialog, { open: true, draft: seriesInstance, members, timeZones })
    await page.getByRole('button', { name: 'Delete this event' }).click()
    await expect.element(page.getByText('Delete this event?')).toBeInTheDocument()
    await expect.element(page.getByRole('button', { name: 'Yes, delete' })).toBeInTheDocument()
    await page.getByRole('button', { name: 'Keep it' }).click()
    await expect.element(page.getByRole('button', { name: 'Delete this event' })).toBeInTheDocument()
  })

  it('a guest sees someone else’s event read only', async () => {
    render(EventDialog, {
      open: true,
      draft: {
        ...seriesInstance,
        inSeries: false,
        canEdit: false,
        ownerName: 'Ana Lind',
        location: 'Room 2',
        guestLabels: ['Ben Ode', 'Mara Voss'],
        guestRsvps: ['tentative', 'needs_action'],
        myResponse: 'tentative',
      },
      members,
      timeZones,
    })
    await expect.element(page.getByRole('heading', { name: 'Event' })).toBeInTheDocument()
    await expect.element(page.getByText('On Ana Lind’s calendar — only they change it.')).toBeInTheDocument()
    await expect.element(page.getByTestId('event-readonly')).toHaveTextContent('Room 2')
    await expect.element(page.getByTestId('event-readonly')).toHaveTextContent('Ben Ode (maybe), Mara Voss (no answer yet)')
    expect(page.getByTestId('event-form').query()).toBeNull()
    // Wish 17cd2907: invited by a colleague — Accept, Maybe, Decline (calendar.respond); the current answer is pressed.
    await expect.element(page.getByRole('button', { name: 'Maybe' })).toHaveAttribute('aria-pressed', 'true')
    await expect.element(page.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false')
    await expect.element(page.getByRole('button', { name: 'Decline' })).toBeInTheDocument()
  })

  it('monthly: “On the 2nd Tuesday” by default (wish 0dcca583), or “On day 10”', async () => {
    render(EventDialog, {
      open: true,
      draft: newDraft({ day: '2026-11-10', time: '10:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
      members,
      timeZones,
    })
    await page.getByRole('checkbox', { name: 'Repeats' }).click()
    await pick(page.getByRole('combobox', { name: 'Repeat', exact: true }), 'month')
    const by = page.getByTestId('event-repeat-monthly-by')
    await expect.element(by).toHaveTextContent('On the second Tuesday')
    expect(posted().input.rrule).toBe('FREQ=MONTHLY;BYDAY=2TU')
    await pick(by, 'On day 10')
    await expect.element(by).toHaveTextContent('On day 10')
    expect(posted().input.rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=10')
  })

  it('an appointment from mail: says nothing is added yet, posts the proposal, keeps the people from the mail as guests', async () => {
    render(EventDialog, {
      open: true,
      draft: proposalDraft(
        {
          id: 'p-1',
          state: 'open',
          title: 'Call with Mara Voss',
          start: '2026-11-19T14:00:00.000Z',
          end: '2026-11-19T14:30:00.000Z',
          timeZone: 'Europe/Berlin',
          localStart: '2026-11-19T15:00',
          localEnd: '2026-11-19T15:30',
          location: null,
          call: 'https://meet.example/abc',
          attendees: [{ email: 'mara@sender.example', name: 'Mara Voss' }],
          eventId: null,
          organizer: null,
          allDay: false,
          rrule: null,
          replacesEventId: null,
          mail: { messageId: 'm-1', mailboxId: 'b-1', subject: 'Re: Call?', from: { name: 'Mara Voss', address: 'mara@sender.example' } },
        },
        'busy',
      ),
      members,
      timeZones,
    })
    await expect.element(page.getByRole('heading', { name: 'Appointment from mail' })).toBeInTheDocument()
    await expect.element(page.getByText('Not on your calendar yet. Saving adds it and sends the invitation to the guests outside the company.')).toBeInTheDocument()
    await expect.element(page.getByTestId('event-guest')).toHaveTextContent('Mara Voss')
    await expect.element(page.getByTestId('event-guest')).toHaveAttribute('data-email', 'mara@sender.example')
    await expect.element(page.getByRole('button', { name: 'Save and send invitation' })).toBeInTheDocument()
    expect(posted()).toMatchObject({
      id: null,
      proposalId: 'p-1',
      input: { title: 'Call with Mara Voss', start: '2026-11-19T15:00', end: '2026-11-19T15:30', timeZone: 'Europe/Berlin', location: 'https://meet.example/abc' },
    })
    expect(posted().input.attendees).toEqual([{ email: 'mara@sender.example', name: 'Mara Voss' }])
    await page.getByRole('button', { name: 'Remove mara@sender.example' }).click()
    await expect.element(page.getByRole('button', { name: 'Save', exact: true })).toBeInTheDocument()
  })

  it('wish 69d2a3f1: title and description first as one block, then who, when, where, visibility; no other-provider field', async () => {
    render(EventDialog, {
      open: true,
      draft: newDraft({ day: '2026-11-16', time: '14:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
      members,
      timeZones,
    })
    const order = ['title', 'who', 'when', 'where'].map((s) => page.getByTestId(`event-section-${s}`).element())
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(page.getByTestId('event-section-where').element().compareDocumentPosition(page.getByTestId('event-visibility').element()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The description sits in the title block, right under the title.
    expect(page.getByTestId('event-section-title').element().contains(page.getByRole('textbox', { name: 'Description' }).element())).toBe(true)
    await expect.element(page.getByRole('textbox', { name: 'Location' })).toHaveAttribute(
      'placeholder',
      'A room, an address or an external call link (Google, Teams, Zoom …)',
    )
    await page.getByRole('textbox', { name: 'Title' }).fill('Kick-off')
    await page.getByRole('textbox', { name: 'Description' }).fill('Bring the numbers')
    // Typing an address also asks the page's ?/people for contacts (none here): it is invited as typed.
    const people = vi.spyOn(window, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ type: 'success', status: 200, data: stringify({ suggestions: [] }) }), {
        headers: { 'content-type': 'application/json' },
      }),
    )
    await page.getByRole('button', { name: 'Guests', exact: true }).click()
    await page.getByPlaceholder('Add people by name or email').last().fill('kunde@example.org')
    await expect.poll(() => people.mock.calls.some(([url]) => String(url).includes('?/people'))).toBe(true)
    people.mockRestore()
    await page.getByRole('option', { name: 'Invite kunde@example.org' }).click()
    await userEvent.keyboard('{Escape}')
    await expect.element(page.getByTestId('event-guest')).toHaveAttribute('data-email', 'kunde@example.org')
    await page.getByRole('checkbox', { name: 'Add video call' }).click()
    await expect.element(page.getByTestId('event-call-info')).toHaveTextContent(/sends an invitation with the call link to the guests’ email addresses/)
    expect(document.querySelector('[name="callLink"]')).toBeNull()
    const out = posted()
    expect(out.input.notes).toBe('Bring the numbers')
    expect(out.input.attendees).toEqual([{ email: 'kunde@example.org' }])
    expect(out.withCall).toBe(true)
    expect(out.hadCall).toBe(false)
    expect(out.agenda).toEqual([])
    // The call's agenda (itinerary), booked with it: the same field Calls' New call has.
    await page.getByTestId('event-call-agenda').getByTestId('agenda-field-add').click()
    await page.getByRole('textbox', { name: 'Agenda point 1' }).fill('Intro')
    await page.getByRole('textbox', { name: 'Planned minutes for point 1' }).fill('5')
    expect(posted().agenda).toEqual([{ title: 'Intro', plannedMinutes: 5 }])
  })

  it('a failed save shows the plain sentence with agent instructions', async () => {
    render(EventDialog, {
      open: true,
      draft: newDraft({ day: '2026-11-16', time: '14:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
      members,
      timeZones,
      error: 'An event must end after it starts.',
      agent: { attempted: 'Saving an event in the calendar', code: 'CalendarError', nextSteps: [] },
    })
    await expect.element(page.getByTestId('event-error').getByRole('alert')).toHaveTextContent('An event must end after it starts.')
    await expect.element(page.getByRole('button', { name: 'Copy agent instructions' })).toBeVisible()
  })

  describe('a video call on the event (K3)', () => {
    const saved: EventDraft = {
      ...newDraft({ day: '2026-11-16', time: '10:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
      id: 'e1',
      title: 'Customer call',
      guests: ['ben'],
    }

    it('a past event’s call offers its summary and transcript in the dialog', async () => {
      const withCall = { ...saved, callId: 'c1', joinUrl: '/calls/c1' }
      render(EventDialog, { open: true, draft: { ...withCall, ends: '2020-01-01T10:00:00.000Z' }, members, timeZones })
      await expect.element(page.getByRole('button', { name: 'Summary and transcript' })).toBeVisible()
    })

    it('an upcoming event’s call shows no summary yet', async () => {
      render(EventDialog, { open: true, draft: { ...saved, callId: 'c1', joinUrl: '/calls/c1', ends: '2999-01-01T10:00:00.000Z' }, members, timeZones })
      await expect.element(page.getByRole('link', { name: 'Join call' })).toBeVisible()
      expect(page.getByRole('button', { name: 'Summary and transcript' }).elements()).toHaveLength(0)
    })

    it('our call needs a timed, single event with a guest: otherwise the choice is off with the reason', async () => {
      render(EventDialog, {
        open: true,
        draft: { ...newDraft({ day: '2026-11-16', time: '14:00', timeZone: 'Europe/Berlin', visibility: 'busy' }), guests: ['ben'] },
        members,
        timeZones,
      })
      const call = page.getByRole('checkbox', { name: 'Add video call' })
      await call.click()
      expect(posted().withCall).toBe(true)
      await call.click()
      await page.getByRole('checkbox', { name: 'Repeats' }).click()
      await expect.element(call).toBeDisabled()
      await expect.element(page.getByText(/A video call needs a start time/)).toBeInTheDocument()
      await page.getByRole('checkbox', { name: 'Repeats' }).click()
      await expect.element(call).toBeEnabled()
      await page.getByRole('checkbox', { name: 'All day' }).click()
      await expect.element(call).toBeDisabled()
    })

    it('a saved event without a call offers the same choice in the edit form (Save adds it)', async () => {
      render(EventDialog, { open: true, draft: saved, members, timeZones })
      const call = page.getByRole('checkbox', { name: 'Add video call' })
      await expect.element(call).not.toBeChecked()
      await call.click()
      expect(posted()).toMatchObject({ id: 'e1', withCall: true, hadCall: false })
      await expect.element(page.getByRole('button', { name: 'Add a video call' })).not.toBeInTheDocument()
    })

    it('an event with a call: ticked, Join goes to the call, unticking and Save takes it off', async () => {
      render(EventDialog, { open: true, draft: { ...saved, callId: 'c1', joinUrl: '/calls/c1' }, members, timeZones })
      const call = page.getByRole('checkbox', { name: 'Add video call' })
      await expect.element(call).toBeChecked()
      await expect.element(page.getByRole('link', { name: 'Join call' })).toHaveAttribute('href', '/calls/c1')
      await expect.element(page.getByText(/The call is booked for this time/)).toBeInTheDocument()
      await call.click()
      expect(posted()).toMatchObject({ id: 'e1', withCall: false, hadCall: true })
    })

    it('a guest joins from someone else’s event too', async () => {
      render(EventDialog, {
        open: true,
        draft: { ...saved, canEdit: false, ownerName: 'Ben Ode', callId: 'c1', joinUrl: '/calls/c1' },
        members,
        timeZones,
      })
      await expect.element(page.getByRole('link', { name: 'Join call' })).toHaveAttribute('href', '/calls/c1')
      await expect.element(page.getByRole('button', { name: 'Remove call' })).not.toBeInTheDocument()
    })
  })

  describe('describe the event (wish baf740d2)', () => {
    it('fills the form from calendar.event_parse; the person still edits and saves', async () => {
      const posts: Array<{ url: string; body: FormData }> = []
      const realFetch = window.fetch
      window.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        posts.push({ url: String(url), body: init?.body as FormData })
        const parsed = {
          title: 'Lunch with Ben',
          location: null,
          day: '2026-11-17',
          allDay: false,
          startTime: '14:00',
          endDay: '2026-11-17',
          endTime: '15:00',
          repeat: { freq: 'WEEKLY', interval: 1, days: ['TU'] },
          visibility: null,
          withCall: false,
          guests: ['ben'],
          externalGuests: [],
        }
        return new Response(JSON.stringify({ type: 'success', status: 200, data: stringify({ action: 'parse', ok: true, parsed }) }), {
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch
      try {
        render(EventDialog, {
          open: true,
          draft: newDraft({ day: '2026-11-16', time: '09:00', timeZone: 'Europe/Berlin', visibility: 'busy' }),
          members,
          timeZones,
        })
        await page.getByRole('textbox', { name: 'Describe the event' }).fill('tomorrow 2 to 3 lunch with Ben, weekly')
        await page.getByRole('button', { name: 'Fill in' }).click()
        await expect.element(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Lunch with Ben')
        expect(posts[0]!.url).toContain('?/parse')
        expect(posts[0]!.body.get('text')).toBe('tomorrow 2 to 3 lunch with Ben, weekly')
        expect(posts[0]!.body.get('timeZone')).toBe('Europe/Berlin')
        await page.getByRole('textbox', { name: 'Title' }).fill('Lunch with Ben (edited)')
        expect(posted().input).toMatchObject({
          title: 'Lunch with Ben (edited)',
          start: '2026-11-17T14:00',
          end: '2026-11-17T15:00',
          rrule: 'FREQ=WEEKLY;BYDAY=TU',
          attendees: [{ memberId: 'ben' }],
        })
      } finally {
        window.fetch = realFetch
      }
    })

    it('is offered only for a new event', async () => {
      render(EventDialog, { open: true, draft: { ...seriesInstance }, members, timeZones })
      await expect.element(page.getByTestId('event-form')).toBeInTheDocument()
      await expect.element(page.getByTestId('event-describe')).not.toBeInTheDocument()
    })
  })
})
