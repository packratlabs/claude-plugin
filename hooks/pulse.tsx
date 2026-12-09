// The pulse beside the prompt, drawn here rather than in the hooks module because only a `Client` hears the pointer
// in that cell: a click posts, and the hooks module opens the pane.

import type { ClientSurface } from 'claude-code'
import type { Tone } from './logic'

export type PulseProps = { glyph: string; label: string; tone: Tone }

export default function Pulse(props: PulseProps, surface: ClientSurface<true>) {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    // Opens on the press: a terminal may report the release with no button.
    surface.onPointer(event => {
      if (event.type === 'down' && (event.button ?? 'left') === 'left') surface.post({ open: true })
    })
    surface.setState(true)
  }
  return (
    <Text>
      <Text color={props.tone}>{props.glyph}</Text>
      <Text dimColor> {props.label}</Text>
    </Text>
  )
}
