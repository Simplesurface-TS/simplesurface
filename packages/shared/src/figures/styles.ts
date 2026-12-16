/**
 * How each number style writes its numbers, as Bench content (`rule:numbers.STYLES`, F2, 18 Nov): the cue words that say
 * a text is in that style's language, its group and decimal marks, and the scale words it writes ("139 mila",
 * "2,1 mil millones", "3 Mrd."). Today's German values plus Spanish, Italian, French, Dutch and Portuguese. The table
 * is judgement the coordinator tunes on the Bench; the rule that applies it (./continental.ts) stays code.
 *
 * Scale words come in two places:
 *   - `anywhere`: read in every text, whatever its style (the German words the reader has always read everywhere:
 *     "1,2 Mio.", "3 Milliarden");
 *   - a style's `scales`: read only in a text of that style, so a false friend means what its language means there
 *     ("Billion" is a million million in German, "billón" in Spanish, "biljoen" in Dutch, "billion" in French,
 *     "bilião" in Portugal; Brazil's "bilhão" is a thousand million). They win over the English words in that text.
 */
import { z } from "zod";
import { benchTable } from "./bench-tables.js";

export const NUMBER_STYLES_KEY = "rule:numbers.STYLES";

const ScalesSchema = z.record(
  z
    .string()
    .min(1)
    .max(40)
    .regex(/^[\p{Ll}]+(?: [\p{Ll}]+)?$/u, "a scale word is one or two lower-case words"),
  z.number().positive().finite()
);

export const NumberStyleSchema = z
  .object({
    /** The style's name as the Bench shows it ("Spanish"). */
    name: z.string().min(1).max(40),
    /** What groups digits: "." ("139.500") and/or a space ("139 500"; spaces are joined in every text already). */
    group: z
      .array(z.enum([".", " "]))
      .min(1)
      .max(2),
    /** What marks decimals. Every style here writes a comma ("46,5"); English, the reader's own, writes a dot. */
    decimal: z.literal(","),
    /** Lower-case words that say a text is in this style's language (function words, never English ones). */
    cues: z.array(z.string().min(1).max(40)).max(400),
    /** Letters that make a word a cue ("äöüß"): a word with one in it counts as one. */
    letters: z.string().max(40),
    /** Scale words read only in a text of this style, by what they multiply. */
    scales: ScalesSchema,
  })
  .strict();
export type NumberStyle = z.infer<typeof NumberStyleSchema>;

export const NumberStylesSchema = z
  .object({
    /** The numbers decide when they lean one way by this many (continental-only shapes against English-only ones). */
    margin: z.number().int().min(1).max(20),
    /** A language hint needs at least this many cue words … */
    minCues: z.number().int().min(1).max(20),
    /** … making at least one word in this many. */
    wordsPerCue: z.number().int().min(2).max(200),
    /** Scale words read in every text, by what they multiply. */
    anywhere: ScalesSchema,
    /** The styles, in order: when two languages' cues tie, the first wins. */
    styles: z.array(NumberStyleSchema).max(20),
  })
  .strict();
export type NumberStyles = z.infer<typeof NumberStylesSchema>;

const words = (s: string): string[] => s.split(" ");

/** Today's values (German, until 18 Nov the only style) and the five added with F2. */
export const NUMBER_STYLES_DEFAULT: NumberStyles = {
  margin: 2,
  minCues: 2,
  wordsPerCue: 12,
  anywhere: {
    tausend: 1e3,
    tsd: 1e3,
    millionen: 1e6,
    mio: 1e6,
    milliarden: 1e9,
    mrd: 1e9,
  },
  styles: [
    {
      name: "German",
      group: ["."],
      decimal: ",",
      cues: words(
        "und mit von für wurden wurde wird werden ist sind nicht eine einer einen einem auf bei auch sich nach zum zur " +
          "rund prozent millionen milliarden mio mrd tsd gegenüber insgesamt im jahr jahres vorjahr bis zu über unter"
      ),
      letters: "äöüß",
      scales: { milliarde: 1e9, billion: 1e12, billionen: 1e12 },
    },
    {
      name: "Spanish",
      group: ["."],
      decimal: ",",
      cues: words(
        "el la los las del de y en que por para con una un es se al como más según año años millones mil entre sobre " +
          "también fue este esta desde hasta respecto cifra unos unas pero sus fueron"
      ),
      letters: "ñ¿¡",
      scales: {
        mil: 1e3,
        millón: 1e6,
        millon: 1e6,
        millones: 1e6,
        "mil millones": 1e9,
        millardo: 1e9,
        millardos: 1e9,
        billón: 1e12,
        billon: 1e12,
        billones: 1e12,
      },
    },
    {
      name: "Italian",
      group: ["."],
      decimal: ",",
      cues: words(
        "il lo gli le della delle dei degli del di da che per con una un è sono nel nella nei anche più anno anni " +
          "milioni miliardi mila rispetto tra fra dal dalla alla alle stato stata secondo"
      ),
      letters: "ìò",
      scales: {
        mila: 1e3,
        milione: 1e6,
        milioni: 1e6,
        mln: 1e6,
        miliardo: 1e9,
        miliardi: 1e9,
        mld: 1e9,
      },
    },
    {
      name: "French",
      group: [".", " "],
      decimal: ",",
      cues: words(
        "le la les des du de et est une un dans sur avec qui que au aux ont été sont cette ces leur milliards selon " +
          "année entre depuis contre hausse baisse"
      ),
      letters: "çœêû",
      scales: { mille: 1e3, milliard: 1e9, milliards: 1e9, billion: 1e12, billions: 1e12 },
    },
    {
      name: "Dutch",
      group: ["."],
      decimal: ",",
      cues: words(
        "de het een en voor zijn dat niet ook bij werd worden wordt jaar naar aan nog uit miljoen miljard procent " +
          "ongeveer gemiddeld bedraagt bedroeg"
      ),
      letters: "",
      scales: {
        duizend: 1e3,
        miljoen: 1e6,
        miljoenen: 1e6,
        mln: 1e6,
        miljard: 1e9,
        miljarden: 1e9,
        mld: 1e9,
        biljoen: 1e12,
      },
    },
    {
      name: "Portuguese",
      group: ["."],
      decimal: ",",
      cues: words(
        "os da dos das de em nos nas para com uma que não são foi pelo pela mais também ano anos milhões bilhões mil " +
          "entre sobre cerca ao aos à segundo foram ainda"
      ),
      letters: "ãõ",
      scales: {
        mil: 1e3,
        milhão: 1e6,
        milhao: 1e6,
        milhões: 1e6,
        milhoes: 1e6,
        mi: 1e6,
        "mil milhões": 1e9,
        bilhão: 1e9,
        bilhao: 1e9,
        bilhões: 1e9,
        bilhoes: 1e9,
        bi: 1e9,
        bilião: 1e12,
        biliões: 1e12,
      },
    },
  ],
};

/** The table in force: the Bench's (handed in by the API), else today's values. */
export const numberStyles: () => NumberStyles = benchTable(
  NUMBER_STYLES_KEY,
  NumberStylesSchema,
  NUMBER_STYLES_DEFAULT
);
