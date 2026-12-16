/**
 * The "Uploading image…" box an image shows while it uploads (live, 17 Nov: a pasted or dropped image showed nothing
 * until the upload finished, then appeared).
 *
 * It is a decoration, never a node: it is drawn in this browser only, so a collaborator never receives a box whose
 * picture lives on someone else's machine, and nothing is saved until the real image is put in its place. Its
 * position follows every edit (the person's own and a collaborator's), so the image lands where the box is.
 *
 * Browser-only (`@tiptap/pm/view`): exported from `./client`, never from the schema.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type Meta = { add: { id: object; pos: number; name: string } } | { remove: { id: object } };

export const uploadPlaceholderKey = new PluginKey<DecorationSet>("simpledocUploadPlaceholder");

function placeholderDom(name: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "simpledoc-image-uploading";
  box.setAttribute("role", "status");
  box.setAttribute("contenteditable", "false");
  const spinner = document.createElement("span");
  spinner.className = "simpledoc-image-uploading-spinner";
  spinner.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = name ? `Uploading ${name}…` : "Uploading image…";
  box.append(spinner, label);
  return box;
}

export const UploadPlaceholder = Extension.create({
  name: "uploadPlaceholder",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: uploadPlaceholderKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            let next = set.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(uploadPlaceholderKey) as Meta | undefined;
            if (meta && "add" in meta) {
              const { id, pos, name } = meta.add;
              const deco = Decoration.widget(pos, () => placeholderDom(name), { id, side: -1 });
              next = next.add(tr.doc, [deco]);
            } else if (meta && "remove" in meta) {
              next = next.remove(
                next.find(undefined, undefined, (spec) => spec.id === meta.remove.id)
              );
            }
            return next;
          },
        },
        props: {
          decorations(state) {
            return uploadPlaceholderKey.getState(state);
          },
        },
      }),
    ];
  },
});

/** Shows the box at `pos` (the start of the selection when not given); returns the transaction to dispatch. */
export function addUploadPlaceholder(
  tr: Transaction,
  id: object,
  name: string,
  pos?: number
): Transaction {
  return tr.setMeta(uploadPlaceholderKey, {
    add: { id, pos: pos ?? tr.selection.from, name },
  } satisfies Meta);
}

/** Takes the box away. */
export function removeUploadPlaceholder(tr: Transaction, id: object): Transaction {
  return tr.setMeta(uploadPlaceholderKey, { remove: { id } } satisfies Meta);
}

/** Where the box is now, or null when it is gone (its place was deleted). */
export function findUploadPlaceholder(state: EditorState, id: object): number | null {
  const set = uploadPlaceholderKey.getState(state);
  const found = set?.find(undefined, undefined, (spec) => spec.id === id) ?? [];
  return found.length ? found[0]!.from : null;
}
