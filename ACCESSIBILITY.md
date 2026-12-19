# GitPulse Accessibility Statement

GitPulse aims to be usable by everyone, including people who use a keyboard,
a screen reader, screen magnification or other assistive technology.

## Standards

GitPulse targets the [Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/)
at level AA. Pages are checked by keyboard and with [axe](https://github.com/dequelabs/axe-core)
at desktop and phone widths when they change.

## Supported environments

- Current versions of Chrome, Edge, Firefox and Safari
- Windows, macOS, iOS and Android
- Screen widths down to 375px

## Known barriers

These are known and planned to be fixed:

- Charts can't be explored point by point with a screen reader. The main
  numbers are also shown as text.
- On the contribution heatmap, screen readers can read each day, but the
  keyboard can't move between days.
- The Year in Pulse video has no captions or text version, and its seek bar
  works only with a mouse or touch.

All open accessibility issues are listed under the
[`accessibility` label](https://github.com/KalyanM45/GitPulse/issues?q=is%3Aissue+is%3Aopen+label%3Aaccessibility).

## Reporting an accessibility issue

If something is hard or impossible to use,
[open an accessibility issue](https://github.com/KalyanM45/GitPulse/issues/new?template=accessibility.yml)
or email mhemakalyan@gmail.com. Please include the page, what you were trying
to do, your browser, and any assistive technology you were using.

## Contributing

Fixes that improve accessibility are very welcome. See the
[contributing guide](CONTRIBUTING.md) to get started.
