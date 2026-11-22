# PWA Diple

A new musical instrument.

## Focus

Implement a pure HTML, JS, and CSS PWA application. The app should implement a musical instrument using following considerations.

## Considerations

* Instrument to use Audio API to record the sample that will be used later to play it in different speed to achive half tone note pitch
  * Put the sample recording button in overlay. Overlay to be triggered from main page with 'gear' graphical button
* Main screen in dark mode split vertically
  * Left side: note pitch
    * Detects multiple touch
    * Touch vertical position defines tone pitch
    * Multiple touches would be multiple notes played at once
  * Right side: strum
    * Any touch would trigger notes playing
    * Any additional touch should start playing note in a new independent channel


