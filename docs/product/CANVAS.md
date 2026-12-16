# Canvas

Canvas is Simplesurface's visual working surface. It gives analysts direct control to arrange, refine, and inspect visual content.

## Reliable core interactions

Canvas must be dependable before it becomes more ambitious. The current priority is reliable:

- multi-selection;
- grouping;
- copying or duplicating multiple items and groups;
- resize handles, especially bottom-edge resizing;
- undo and redo; and
- adjacent interaction defects that make ordinary visual work unreliable.

These are reliability requirements, not optional polish.

## Expected interaction contract

1. Selection is visible and coherent for multiple items or a group.
2. Copying or duplicating preserves intended items and grouping; it does not omit group members or make original selection confusing.
3. Resizing changes the intended edge or corner. A bottom-edge handle is discoverable and consistent with other controls.
4. Undo reverses the most recent supported canvas change. Redo restores it until a new edit creates divergent history.
5. An unavailable action is visibly unavailable rather than appearing to succeed with no effect.
6. Opening Moe, changing layout, or switching to a document does not lose canvas changes.

## Moe and canvas

When Moe is open, canvas is the single working surface beside it for visual work. A run result reaches the canvas only when the analyst chooses "Send to canvas", which is offered while the canvas is open. Moe should state what it read from the canvas and, where relevant, what is selected.

## Released behaviour

Canvas exists in V3. This priority direction does not claim every interaction already meets the contract.

## Open decisions

- Canvas actions included in the first complete undo/redo history.
- Keyboard, touch, and accessibility equivalents for selection and resizing.
- Presentation and recovery for partial import, paste, or duplicate failures.
