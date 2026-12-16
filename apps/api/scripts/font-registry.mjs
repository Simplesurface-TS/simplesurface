// The simpleslides font registry: every face a look may name, read by simpleslides-fonts.mjs (the embedded faces) and
// design-font-metrics.mjs (their width tables), so the two never disagree. All OFL 1.1, from @fontsource packages,
// Latin subset. G2's seven first, in their order (house-fonts.ts keeps their rules byte for byte), then the look
// registry's thirteen.
//
// `weights` are the upright weights embedded: 300/400/600 where the face has them. Playfair Display, EB Garamond and
// Lora start at 400 (a 300 title falls back to 400 in the browser, and the width table's nearest weight is 400 too);
// Libre Caslon Text has no 600, so its 700 stands in (the browser picks 700 for 600, and so does the measure). The mono
// faces are drawn at 500 only. `extra`: weights the Styles ask for beyond those (IBM Plex Mono 400, the 500s, the heavy
// titles: Archivo 800/900, Manrope 800, Space Grotesk 700, Inter and Arimo 700), embedded only in a deck whose kit asks
// for them (frame.ts kitFaces: its title weight, or its `weights`), so no other deck changes. `italic`: the face has a
// real italic 400 (embedded only when a kit sets italic).
// `kind` picks the fallback stack (frame.ts): serif → Georgia, "Times New Roman"; sans → Arial's metric twins.

export const FONT_REGISTRY = [
  // G2
  {
    family: "Geist",
    pkg: "@fontsource/geist",
    slug: "geist",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [500],
    italic: true,
    copyright: "Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font)",
  },
  {
    family: "IBM Plex Mono",
    pkg: "@fontsource/ibm-plex-mono",
    slug: "ibm-plex-mono",
    kind: "mono",
    weights: [500],
    extra: [400],
    italic: false,
    copyright: "Copyright 2017 IBM Corp.",
  },
  {
    family: "Inter",
    pkg: "@fontsource/inter",
    slug: "inter",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [500, 700],
    italic: true,
    copyright: "Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)",
  },
  {
    family: "IBM Plex Sans",
    pkg: "@fontsource/ibm-plex-sans",
    slug: "ibm-plex-sans",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [500],
    italic: true,
    copyright: "Copyright 2017 IBM Corp.",
  },
  {
    family: "Arimo",
    pkg: "@fontsource/arimo",
    slug: "arimo",
    kind: "sans",
    weights: [400, 600],
    extra: [700],
    italic: true,
    copyright: "Copyright 2020 The Arimo Project Authors (https://github.com/googlefonts/arimo)",
  },
  {
    family: "Newsreader",
    pkg: "@fontsource/newsreader",
    slug: "newsreader",
    kind: "serif",
    weights: [300, 400, 600],
    extra: [500],
    italic: true,
    copyright:
      "Copyright 2020 The Newsreader Project Authors (https://github.com/productiontype/Newsreader)",
  },
  {
    family: "JetBrains Mono",
    pkg: "@fontsource/jetbrains-mono",
    slug: "jetbrains-mono",
    kind: "mono",
    weights: [500],
    italic: false,
    copyright:
      "Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)",
  },
  // The look registry: serif
  {
    family: "Source Serif 4",
    pkg: "@fontsource/source-serif-4",
    slug: "source-serif-4",
    kind: "serif",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2014-2021 Adobe Systems Incorporated (http://www.adobe.com/), with Reserved Font Name 'Source'",
  },
  {
    family: "Fraunces",
    pkg: "@fontsource/fraunces",
    slug: "fraunces",
    kind: "serif",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2020 The Fraunces Project Authors (https://github.com/undercasetype/Fraunces)",
  },
  {
    family: "Playfair Display",
    pkg: "@fontsource/playfair-display",
    slug: "playfair-display",
    kind: "serif",
    weights: [400, 600],
    italic: true,
    copyright:
      "Copyright 2017 The Playfair Display Project Authors (https://github.com/clauseggers/Playfair-Display), with Reserved Font Name 'Playfair Display'",
  },
  {
    family: "Libre Caslon Text",
    pkg: "@fontsource/libre-caslon-text",
    slug: "libre-caslon-text",
    kind: "serif",
    weights: [400, 700],
    italic: true,
    copyright:
      "Copyright 2012 The Libre Caslon Text Project Authors (https://github.com/impallari/Libre-Caslon-Text)",
  },
  {
    family: "EB Garamond",
    pkg: "@fontsource/eb-garamond",
    slug: "eb-garamond",
    kind: "serif",
    weights: [400, 600],
    extra: [500],
    italic: true,
    copyright:
      "Copyright 2017 The EB Garamond Project Authors (https://github.com/octaviopardo/EBGaramond12)",
  },
  {
    family: "Lora",
    pkg: "@fontsource/lora",
    slug: "lora",
    kind: "serif",
    weights: [400, 600],
    italic: true,
    copyright:
      "Copyright 2011 The Lora Project Authors (https://github.com/cyrealtype/Lora-Cyrillic), with Reserved Font Name 'Lora'",
  },
  {
    family: "Merriweather",
    pkg: "@fontsource/merriweather",
    slug: "merriweather",
    kind: "serif",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2024 The Merriweather Project Authors (https://github.com/EbenSorkin/Merriweather4), with Reserved Font Name 'Merriweather'",
  },
  // The look registry: sans
  {
    family: "Manrope",
    pkg: "@fontsource/manrope",
    slug: "manrope",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [800],
    italic: false,
    copyright: "Copyright 2019 The Manrope Project Authors (https://github.com/sharanda/manrope)",
  },
  {
    family: "DM Sans",
    pkg: "@fontsource/dm-sans",
    slug: "dm-sans",
    kind: "sans",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2014 The DM Sans Project Authors (https://github.com/googlefonts/dm-fonts)",
  },
  {
    family: "Work Sans",
    pkg: "@fontsource/work-sans",
    slug: "work-sans",
    kind: "sans",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2019 The Work Sans Project Authors (https://github.com/weiweihuanghuang/Work-Sans)",
  },
  {
    family: "Space Grotesk",
    pkg: "@fontsource/space-grotesk",
    slug: "space-grotesk",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [700],
    italic: false,
    copyright:
      "Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)",
  },
  {
    family: "Public Sans",
    pkg: "@fontsource/public-sans",
    slug: "public-sans",
    kind: "sans",
    weights: [300, 400, 600],
    italic: true,
    copyright:
      "Copyright 2015 The Public Sans Project Authors (https://github.com/uswds/public-sans)",
  },
  {
    family: "Archivo",
    pkg: "@fontsource/archivo",
    slug: "archivo",
    kind: "sans",
    weights: [300, 400, 600],
    extra: [800, 900],
    italic: true,
    copyright:
      "Copyright 2020 The Archivo Project Authors (https://github.com/Omnibus-Type/Archivo)",
  },
];
