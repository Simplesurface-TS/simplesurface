/* eslint-disable no-undef, no-unused-vars */
/* Blitz <-> OnlyOffice bridge plugin (V1 — Pass 30).
 *
 * Runs as an autostart, invisible (isVisual: false) plugin inside every
 * OnlyOffice editor iframe Blitz mounts (word / cell / slide). Opens a
 * postMessage channel with the hosting Blitz page (two iframes up from
 * this plugin: plugin -> editor -> Blitz page) and relays commands from
 * Moe / context menus into the editor's Api.* surface through
 * Asc.plugin.callCommand.
 *
 * Message protocol:
 *   Host -> plugin:  { source: "blitz-oo-host", type, reqId, ...args }
 *   Plugin -> host:  { source: "blitz-oo-plugin", type: "ready" | "result" | "error", reqId?, payload? }
 *
 * Every host -> plugin command carries a reqId; the plugin echoes it back
 * on the reply so the host can correlate requests (the host can have
 * many in-flight at once during a Moe "write_to_document" burst).
 *
 * Editor type is exposed via window.Asc.plugin.info.editorType at init:
 *   "word"  -> docx commands (insertParagraph, insertHeading, ...)
 *   "cell"  -> xlsx commands (setCell, setRange)
 *   "slide" -> pptx commands (addSlide)
 * Commands for the wrong editor type reply with { error: "wrong_editor_type" }.
 */

(function () {
  "use strict";

  // The Blitz page window (plugin -> editor -> Blitz). Computed lazily on
  // first use because window.parent.parent access can throw in obscure
  // embed cases.
  var hostWindow = null;
  function getHostWindow() {
    if (hostWindow) return hostWindow;
    try {
      if (window.parent && window.parent !== window && window.parent.parent) {
        hostWindow = window.parent.parent;
        return hostWindow;
      }
    } catch (_e) {
      /* cross-origin; fall through */
    }
    return null;
  }

  // The Blitz page's origin. Replies now carry document text (the analyst's selection, the paragraphs Moe edits), so
  // they go to that origin only, never "*". The plugin is served from the app's own origin, so the page's origin is
  // usually readable directly; when it is not (the plugin served from another host), the browser's list of ancestor
  // origins gives it (its last entry is the top page). "*" is left only for a browser that tells neither.
  var hostOrigin = null;
  function getHostOrigin(w) {
    if (hostOrigin) return hostOrigin;
    try {
      if (w && w.location && w.location.origin && w.location.origin !== "null") {
        hostOrigin = w.location.origin;
        return hostOrigin;
      }
    } catch (_e) {
      /* cross-origin: fall through */
    }
    try {
      var anc = window.location && window.location.ancestorOrigins;
      if (anc && anc.length) {
        hostOrigin = anc[anc.length - 1];
        return hostOrigin;
      }
    } catch (_e) {
      /* not supported */
    }
    return "*";
  }

  function postToHost(msg) {
    var w = getHostWindow();
    if (!w) return;
    try {
      var out = {};
      out.source = "blitz-oo-plugin";
      for (var k in msg) {
        if (Object.prototype.hasOwnProperty.call(msg, k)) out[k] = msg[k];
      }
      w.postMessage(out, getHostOrigin(w));
    } catch (_e) {
      /* ignore */
    }
  }

  function replyOk(reqId, payload) {
    postToHost({ type: "result", reqId: reqId, payload: payload == null ? null : payload });
  }
  function replyErr(reqId, error) {
    postToHost({ type: "error", reqId: reqId, error: String(error) });
  }

  /* ---- Command dispatcher ---------------------------------------- */

  function dispatch(cmd) {
    var reqId = cmd.reqId;
    var ed =
      (window.Asc &&
        window.Asc.plugin &&
        window.Asc.plugin.info &&
        window.Asc.plugin.info.editorType) ||
      "word";
    try {
      // Editor-scoped commands
      if (
        cmd.type === "insertParagraph" ||
        cmd.type === "insertHeading" ||
        cmd.type === "insertList" ||
        cmd.type === "insertTable" ||
        cmd.type === "insertPageBreak" ||
        cmd.type === "insertHtml" ||
        cmd.type === "replaceSelection" ||
        cmd.type === "readSelection" ||
        cmd.type === "editParagraphs"
      ) {
        if (ed !== "word") return replyErr(reqId, "wrong_editor_type:" + ed);
      }
      if (cmd.type === "setCell" || cmd.type === "setRange" || cmd.type === "writeSheet") {
        if (ed !== "cell") return replyErr(reqId, "wrong_editor_type:" + ed);
      }
      if (
        cmd.type === "addSlide" ||
        cmd.type === "writeSlides" ||
        cmd.type === "addSlideComments" ||
        cmd.type === "replaceSlideText" ||
        cmd.type === "replyToComment"
      ) {
        if (ed !== "slide") return replyErr(reqId, "wrong_editor_type:" + ed);
      }

      switch (cmd.type) {
        case "ping":
          return replyOk(reqId, { editorType: ed });
        case "insertParagraph":
          return doInsertParagraph(reqId, cmd);
        case "insertHeading":
          return doInsertHeading(reqId, cmd);
        case "insertList":
          return doInsertList(reqId, cmd);
        case "insertTable":
          return doInsertTable(reqId, cmd);
        case "insertPageBreak":
          return doInsertPageBreak(reqId, cmd);
        case "insertHtml":
          return doInsertHtml(reqId, cmd);
        case "replaceSelection":
          return doReplaceSelection(reqId, cmd);
        case "getSelectionText":
          return doGetSelectionText(reqId, cmd);
        case "readSelection":
          return doReadSelection(reqId);
        case "editParagraphs":
          return doEditParagraphs(reqId, cmd);
        case "setCell":
          return doSetCell(reqId, cmd);
        case "setRange":
          return doSetRange(reqId, cmd);
        case "writeSheet":
          return doWriteSheet(reqId, cmd);
        case "addSlide":
          return doAddSlide(reqId, cmd);
        case "writeSlides":
          return doWriteSlides(reqId, cmd);
        case "addSlideComments":
          return doAddSlideComments(reqId, cmd);
        case "replaceSlideText":
          return doReplaceSlideText(reqId, cmd);
        case "getComments":
          return doGetComments(reqId);
        case "replyToComment":
          return doReplyToComment(reqId, cmd);
        default:
          return replyErr(reqId, "unknown_command:" + cmd.type);
      }
    } catch (e) {
      replyErr(reqId, (e && e.message) || String(e));
    }
  }

  /* ---- WORD (docx) commands ------------------------------------- */

  // callCommand serializes the function body to a web-worker-ish sandbox
  // that has access to Api.* but cannot close over plugin-side variables.
  // We therefore pass command args via Asc.scope so they're visible
  // inside the worker. The callback fires after the doc mutation commits.

  // DS 9.4 refuses any command whose code has the word "import" followed by a space or "(" (its macro sanitizer:
  // "Security: static import is not allowed in macros"), and a command's code carries all of Asc.scope as JSON. So
  // ordinary text such as "net import position" in a slide, a table or a Moe comment got the command refused, and
  // every later one too while it stayed in scope. Args therefore travel hex-encoded (hex can't spell a word) and are
  // decoded first thing inside the command, where the function bodies read Asc.scope.__blitz as before.
  function toHex(s) {
    var bytes = new TextEncoder().encode(s);
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += ("0" + bytes[i].toString(16)).slice(-2);
    return out;
  }

  // `helpers`: named functions the command calls. A command runs from its own source, so it can't reach this file's.
  function callWithArgs(args, fn, isCalc, callback, helpers) {
    Asc.scope.__blitz = toHex(JSON.stringify(args));
    var lib = "";
    for (var h = 0; helpers && h < helpers.length; h++) lib += helpers[h].toString() + "\n";
    var body =
      "Asc.scope.__blitz = JSON.parse(decodeURIComponent(Asc.scope.__blitz.replace(/(..)/g, '%$1')));\n" +
      lib +
      "return (" +
      fn.toString() +
      ")();";
    window.Asc.plugin.callCommand(new Function(body), false, isCalc, callback);
  }

  function doInsertParagraph(reqId, cmd) {
    var text = cmd.text || "";
    var marks = cmd.marks || {};
    callWithArgs(
      {
        text: text,
        bold: !!marks.bold,
        italic: !!marks.italic,
        underline: !!marks.underline,
      },
      function () {
        var oDoc = Api.GetDocument();
        var p = Api.CreateParagraph();
        var run = p.AddText(Asc.scope.__blitz.text);
        if (Asc.scope.__blitz.bold) run.SetBold(true);
        if (Asc.scope.__blitz.italic) run.SetItalic(true);
        if (Asc.scope.__blitz.underline) run.SetUnderline(true);
        oDoc.InsertContent([p], { KeepTextOnly: false });
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doInsertHeading(reqId, cmd) {
    var level = Math.max(1, Math.min(6, cmd.level || 1));
    var text = cmd.text || "";
    callWithArgs(
      { level: level, text: text },
      function () {
        var oDoc = Api.GetDocument();
        var p = Api.CreateParagraph();
        try {
          var styleName = "Heading " + Asc.scope.__blitz.level;
          var style = oDoc.GetStyle(styleName);
          if (style) p.SetStyle(style);
        } catch (_e) {
          /* style missing in template — fall back to plain paragraph with bold */
        }
        p.AddText(Asc.scope.__blitz.text);
        oDoc.InsertContent([p], { KeepTextOnly: false });
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doInsertList(reqId, cmd) {
    var ordered = !!cmd.ordered;
    var items = Array.isArray(cmd.items) ? cmd.items : [];
    callWithArgs(
      { ordered: ordered, items: items },
      function () {
        var oDoc = Api.GetDocument();
        var numbering = Api.CreateNumbering(Asc.scope.__blitz.ordered ? "numbered" : "bullet");
        var numLvl = numbering.GetLevel(0);
        var content = [];
        for (var i = 0; i < Asc.scope.__blitz.items.length; i++) {
          var txt = Asc.scope.__blitz.items[i];
          var p = Api.CreateParagraph();
          p.SetNumbering(numLvl);
          p.AddText(typeof txt === "string" ? txt : (txt && txt.text) || "");
          content.push(p);
        }
        oDoc.InsertContent(content, { KeepTextOnly: false });
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doInsertTable(reqId, cmd) {
    var headers = Array.isArray(cmd.headers) ? cmd.headers : null;
    var rows = Array.isArray(cmd.rows) ? cmd.rows : [];
    var colCount = headers ? headers.length : rows[0] ? rows[0].length : 1;
    var rowCount = (headers ? 1 : 0) + rows.length;
    if (colCount < 1) colCount = 1;
    if (rowCount < 1) rowCount = 1;
    callWithArgs(
      { headers: headers, rows: rows, cols: colCount, rowsN: rowCount },
      function () {
        var oDoc = Api.GetDocument();
        var table = Api.CreateTable(Asc.scope.__blitz.cols, Asc.scope.__blitz.rowsN);
        var rowIdx = 0;
        if (Asc.scope.__blitz.headers) {
          var hRow = table.GetRow(0);
          for (var c = 0; c < Asc.scope.__blitz.headers.length; c++) {
            var cell = hRow.GetCell(c);
            var p = cell.GetContent().GetElement(0);
            // Bold header text.
            var hRun = p.AddText(String(Asc.scope.__blitz.headers[c] || ""));
            hRun.SetBold(true);
          }
          rowIdx = 1;
        }
        for (var r = 0; r < Asc.scope.__blitz.rows.length; r++) {
          var tRow = table.GetRow(rowIdx + r);
          if (!tRow) continue;
          var rowArr = Asc.scope.__blitz.rows[r] || [];
          for (var c2 = 0; c2 < rowArr.length; c2++) {
            var cell2 = tRow.GetCell(c2);
            if (!cell2) continue;
            var p2 = cell2.GetContent().GetElement(0);
            p2.AddText(String(rowArr[c2] == null ? "" : rowArr[c2]));
          }
        }
        oDoc.InsertContent([table], { KeepTextOnly: false });
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doInsertPageBreak(reqId, _cmd) {
    window.Asc.plugin.callCommand(
      function () {
        var oDoc = Api.GetDocument();
        var p = Api.CreateParagraph();
        p.AddPageBreak();
        oDoc.InsertContent([p], { KeepTextOnly: false });
      },
      false,
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  // HTML path: OnlyOffice 7.3+ exposes a pasteHtml action on the editor's
  // internal API via executeMethod("PasteHtml", [html]). If that method
  // isn't available on this server build, we degrade to a plain-text
  // insertion of the HTML-stripped content so callers always get *some*
  // output rather than a silent no-op.
  function doInsertHtml(reqId, cmd) {
    var html = String(cmd.html || "");
    try {
      window.Asc.plugin.executeMethod("PasteHtml", [html], function () {
        replyOk(reqId);
      });
    } catch (_e) {
      callWithArgs(
        { text: html.replace(/<[^>]*>/g, "") },
        function () {
          var oDoc = Api.GetDocument();
          var p = Api.CreateParagraph();
          p.AddText(Asc.scope.__blitz.text);
          oDoc.InsertContent([p], { KeepTextOnly: false });
        },
        false,
        function () {
          replyOk(reqId);
        }
      );
    }
  }

  function doReplaceSelection(reqId, cmd) {
    var text = String(cmd.text || "");
    callWithArgs(
      { text: text },
      function () {
        var oDoc = Api.GetDocument();
        var range = oDoc.GetRangeBySelect();
        if (range && range.Delete) range.Delete();
        var p = Api.CreateParagraph();
        p.AddText(Asc.scope.__blitz.text);
        oDoc.InsertContent([p], { KeepTextOnly: false });
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doGetSelectionText(reqId, _cmd) {
    window.Asc.plugin.callCommand(
      function () {
        var oDoc = Api.GetDocument();
        var range = oDoc.GetRangeBySelect();
        if (!range) return "";
        return range.GetText ? range.GetText() : "";
      },
      false,
      true,
      function (res) {
        replyOk(reqId, { text: (res && res.value) || "" });
      }
    );
  }

  /* ---- Moe in the DOCX editor ----------------------------------- */

  // A command's return value travels as a JSON string and is parsed here: a string survives every DS build's
  // serialization unchanged, and a refused command (undefined, or anything that is not our JSON) reads as failed.
  function parseCommandResult(res) {
    if (typeof res !== "string") return null;
    try {
      var v = JSON.parse(res);
      return v && typeof v === "object" ? v : null;
    } catch (_e) {
      return null;
    }
  }

  // What a paragraph holds besides plain text runs, which ApiParagraph.SetText would drop without a trace (none of it
  // shows in GetText): "image", "link", "footnote", "field", "comment", or "other" for any element the API does not
  // name as a run. Errs towards marking: a paragraph wrongly marked is only refused a replace, one wrongly passed would
  // lose content. Runs inside a command (passed in through callWithArgs' helpers).
  function blitzRichOf(p) {
    var kinds = {};
    try {
      var d = typeof p.GetAllDrawingObjects === "function" ? p.GetAllDrawingObjects() : null;
      if (d && d.length) kinds.image = 1;
    } catch (_e) {
      kinds.other = 1;
    }
    try {
      var count = typeof p.GetElementsCount === "function" ? p.GetElementsCount() : 0;
      for (var i = 0; i < count; i++) {
        var el = p.GetElement(i);
        var t = el && typeof el.GetClassType === "function" ? String(el.GetClassType()) : "";
        if (t === "hyperlink") kinds.link = 1;
        else if (t !== "run") kinds.other = 1;
      }
    } catch (_e) {
      kinds.other = 1;
    }
    // Footnote marks, fields and comment anchors show only in ToJSON. Deployed DS 9.4.0.1
    // (sdkjs word/apiBuilder.js @v9.4.1.22) exposes ApiParagraph.ToJSON. Without it (absent on
    // this build, or it throws), the paragraph counts as holding other content, so it is never
    // rewritten whole; insert_after and delete still run.
    try {
      if (typeof p.ToJSON !== "function") throw new Error("no ToJSON");
      var js = p.ToJSON(false, false);
      var s = typeof js === "string" ? js : JSON.stringify(js || "");
      if (/"type"\s*:\s*"hyperlink"/.test(s)) kinds.link = 1;
      if (/"type"\s*:\s*"(drawing|image|inline|anchor|shape|chart)"/.test(s)) kinds.image = 1;
      if (/"type"\s*:\s*"(footnoteReference|endnoteReference|footnote|endnote)"/i.test(s))
        kinds.footnote = 1;
      if (/"type"\s*:\s*"(fldChar|fldSimple|instrText|field|complexField)"/i.test(s))
        kinds.field = 1;
      if (/"type"\s*:\s*"(commentRangeStart|commentRangeEnd|commentReference|comment)"/i.test(s))
        kinds.comment = 1;
    } catch (_e) {
      kinds.other = 1;
    }
    var out = [];
    for (var k in kinds) if (Object.prototype.hasOwnProperty.call(kinds, k)) out.push(k);
    return out;
  }

  // What "Ask Moe" sends to the chat: the selected words and every paragraph they touch, each with its place in the
  // file (its index among all paragraphs, table cells included) and its whole text, so Moe can rewrite a paragraph
  // and code can find it again. With nothing selected, the paragraph the cursor is in.
  function doReadSelection(reqId) {
    callWithArgs(
      {},
      function () {
        var squash = function (s) {
          return String(s == null ? "" : s)
            .replace(/\s+/g, " ")
            .trim();
        };
        var textOf = function (p) {
          return squash(p.GetText({ Numbering: false }));
        };
        var oDoc = Api.GetDocument();
        var all = oDoc.GetAllParagraphs();
        var range = oDoc.GetRangeBySelect();
        var selected = range && range.GetText ? squash(range.GetText({ Numbering: false })) : "";
        var picked = range && range.GetAllParagraphs ? range.GetAllParagraphs() : [];
        if (!picked || !picked.length) {
          var cur = oDoc.GetCurrentParagraph ? oDoc.GetCurrentParagraph() : null;
          picked = cur ? [cur] : [];
        }
        var ids = {};
        for (var i = 0; i < all.length; i++) ids[all[i].GetInternalId()] = i;
        var paragraphs = [];
        for (var k = 0; k < picked.length && paragraphs.length < 40; k++) {
          var at = ids[picked[k].GetInternalId()];
          var text = textOf(picked[k]);
          if (at === undefined || !text) continue;
          // What else it holds (blitzRichOf), so Moe knows not to rewrite it whole.
          var rich = blitzRichOf(picked[k]);
          paragraphs.push(
            rich.length ? { index: at, text: text, rich: rich } : { index: at, text: text }
          );
        }
        return JSON.stringify({ text: selected, paragraphs: paragraphs, count: all.length });
      },
      false,
      function (res) {
        var v = parseCommandResult(res);
        if (!v) return replyErr(reqId, "command_failed");
        replyOk(reqId, v);
      },
      [blitzRichOf]
    );
  }

  // Moe's edits to the DOCX, in ONE command, so the analyst's Ctrl+Z takes back the whole edit in one step. Each op
  // names its paragraph by the text Moe read (`before`) and, as a hint, its index; ops are
  //   { op: "replace", before, text, index? }  the paragraph's words become `text` (blank lines start new paragraphs
  //                                            in the same style); its style, numbering and first font stay;
  //   { op: "insert_after", before, text, index? }  new paragraphs after it, in its style (a heading's: its next
  //                                            paragraph's);
  //   { op: "delete", before, index? }.
  // Nothing is written unless every op finds its paragraph exactly as Moe read it: a paragraph the analyst (or a
  // co-editor) changed since, or that now appears twice with no index to tell them apart, stops the whole edit, and
  // the reply says which. After writing, each paragraph is read back, so the reply says what actually changed.
  function doEditParagraphs(reqId, cmd) {
    callWithArgs(
      { ops: Array.isArray(cmd.ops) ? cmd.ops : [] },
      function () {
        var ops = Asc.scope.__blitz.ops;
        var squash = function (s) {
          return String(s == null ? "" : s)
            .replace(/\s+/g, " ")
            .trim();
        };
        var textOf = function (p) {
          return squash(p.GetText({ Numbering: false }));
        };
        var partsOf = function (t) {
          var out = [];
          var raw = String(t == null ? "" : t).split(/\n\s*\n|\r\n|\n/);
          for (var i = 0; i < raw.length; i++) {
            var s = squash(raw[i]);
            if (s) out.push(s);
          }
          return out;
        };
        var setText = function (p, t) {
          if (typeof p.SetText === "function") p.SetText(t);
          else {
            p.RemoveAllElements();
            p.AddText(t);
          }
        };
        var loose = function (t) {
          return squash(
            String(t == null ? "" : t)
              .replace(/\*\*/g, "")
              .replace(/\[image\]/g, " ")
              .replace(/^\s*Section: [^\n]{1,80}?:\s+/, "")
              .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
          );
        };
        var exact = function (a, b) {
          return a === b;
        };
        var looseSame = function (a, b) {
          return loose(a) === loose(b);
        };
        var isHeading = function (p) {
          try {
            var st = p.GetStyle ? p.GetStyle() : null;
            var name = st && st.GetName ? String(st.GetName()) : "";
            return /heading|title/i.test(name);
          } catch (_e) {
            return false;
          }
        };
        var oDoc = Api.GetDocument();
        var all = oDoc.GetAllParagraphs();
        var texts = [];
        for (var i = 0; i < all.length; i++) texts.push(textOf(all[i]));
        // Find every target first; write nothing unless all are found.
        var refused = [];
        var targets = [];
        var used = {};
        for (var n = 0; n < ops.length; n++) {
          var o = ops[n] || {};
          var want = squash(o.before);
          var kind = o.op;
          if (kind !== "replace" && kind !== "insert_after" && kind !== "delete") {
            refused.push({ n: n, why: "bad_op" });
            continue;
          }
          if (!want) {
            refused.push({ n: n, why: "no_before" });
            continue;
          }
          if (kind !== "delete" && !partsOf(o.text).length) {
            refused.push({ n: n, why: "empty" });
            continue;
          }
          var hits = [];
          var same = exact;
          for (var j = 0; j < texts.length; j++) if (same(texts[j], want)) hits.push(j);
          // Moe may have read the paragraph from the saved file, where the reader marks bold (**), list items and
          // pictures: matched again without those marks, still whole and otherwise exact.
          if (!hits.length && loose(want) !== want) {
            same = looseSame;
            for (var j2 = 0; j2 < texts.length; j2++) if (same(texts[j2], want)) hits.push(j2);
          }
          var at = -1;
          if (hits.length === 1) at = hits[0];
          else if (
            hits.length > 1 &&
            typeof o.index === "number" &&
            o.index < texts.length &&
            same(texts[o.index], want)
          )
            at = o.index;
          if (at < 0) {
            refused.push({ n: n, why: hits.length ? "ambiguous" : "changed" });
            continue;
          }
          // SetText drops a paragraph's pictures, links, footnote marks, fields and comment anchors without a trace,
          // so such a paragraph is never rewritten whole. Moe can add after it instead, or tell the analyst.
          if (kind === "replace") {
            var rich = blitzRichOf(all[at]);
            if (rich.length) {
              refused.push({ n: n, why: "rich", kinds: rich });
              continue;
            }
          }
          if (used[at] && (kind !== "insert_after" || used[at] !== "insert_after")) {
            refused.push({ n: n, why: "twice" });
            continue;
          }
          used[at] = kind;
          targets.push({ n: n, at: at, op: o, kind: kind });
        }
        if (refused.length) return JSON.stringify({ applied: false, refused: refused });
        // Write, then read each paragraph back.
        var results = [];
        var lastInserted = {};
        for (var t = 0; t < targets.length; t++) {
          var tg = targets[t];
          var p = all[tg.at];
          var parts = partsOf(tg.op.text);
          if (tg.kind === "delete") {
            var countBefore = oDoc.GetAllParagraphs().length;
            p.Delete();
            results.push({
              n: tg.n,
              op: "delete",
              done: oDoc.GetAllParagraphs().length === countBefore - 1,
              before: texts[tg.at],
            });
            continue;
          }
          var written = [];
          var anchor = p;
          if (tg.kind === "replace") {
            setText(p, parts[0]);
            written.push(textOf(p));
            parts = parts.slice(1);
          } else if (lastInserted[tg.at]) {
            anchor = lastInserted[tg.at];
          }
          var model = isHeading(p) && p.GetNext && p.GetNext() ? p.GetNext() : p;
          for (var q = 0; q < parts.length; q++) {
            var np = model.Copy ? model.Copy() : Api.CreateParagraph();
            setText(np, parts[q]);
            anchor = anchor.InsertParagraph(np, "after", true) || np;
            written.push(textOf(np));
          }
          if (tg.kind === "insert_after") lastInserted[tg.at] = anchor;
          var got = written.join("\n");
          results.push({
            n: tg.n,
            op: tg.kind,
            done: got === partsOf(tg.op.text).join("\n"),
            before: texts[tg.at],
            after: got,
          });
        }
        return JSON.stringify({ applied: true, results: results });
      },
      false,
      function (res) {
        var v = parseCommandResult(res);
        if (!v) return replyErr(reqId, "command_failed");
        replyOk(reqId, v);
      },
      [blitzRichOf]
    );
  }

  /* ---- CELL (xlsx) commands ------------------------------------- */

  function doSetCell(reqId, cmd) {
    var ref = String(cmd.ref || "A1");
    var value = cmd.value;
    callWithArgs(
      { ref: ref, value: value },
      function () {
        var oWorksheet = Api.GetActiveSheet();
        var oCell = oWorksheet.GetRange(Asc.scope.__blitz.ref);
        if (
          typeof Asc.scope.__blitz.value === "string" &&
          Asc.scope.__blitz.value.charAt(0) === "="
        ) {
          oCell.SetValue(Asc.scope.__blitz.value);
        } else {
          oCell.SetValue(Asc.scope.__blitz.value);
        }
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  function doSetRange(reqId, cmd) {
    var ref = String(cmd.ref || "A1");
    var values = Array.isArray(cmd.values) ? cmd.values : [];
    callWithArgs(
      { ref: ref, values: values },
      function () {
        var oWorksheet = Api.GetActiveSheet();
        var oStart = oWorksheet.GetRange(Asc.scope.__blitz.ref);
        var startRow = oStart.GetRow();
        var startCol = oStart.GetCol();
        for (var r = 0; r < Asc.scope.__blitz.values.length; r++) {
          var row = Asc.scope.__blitz.values[r];
          if (!Array.isArray(row)) continue;
          for (var c = 0; c < row.length; c++) {
            var cell = oWorksheet.GetCells(startRow + r, startCol + c);
            cell.SetValue(row[c] == null ? "" : row[c]);
          }
        }
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  // High-level sheet write: single callCommand that drops a 2D block
  // of values at `ref` (default A1). Optional `headers` are written as
  // a bolded first row above the values. This exists so Moe's
  // `write_to_sheet` tool can materialize a whole table in one atomic
  // round-trip instead of chaining N setRange calls.
  function doWriteSheet(reqId, cmd) {
    var ref = String(cmd.ref || "A1");
    var headers = Array.isArray(cmd.headers) ? cmd.headers : null;
    var rows = Array.isArray(cmd.rows) ? cmd.rows : [];
    callWithArgs(
      { ref: ref, headers: headers, rows: rows },
      function () {
        var oWorksheet = Api.GetActiveSheet();
        var oStart = oWorksheet.GetRange(Asc.scope.__blitz.ref);
        var startRow = oStart.GetRow();
        var startCol = oStart.GetCol();
        var rowOffset = 0;
        if (Asc.scope.__blitz.headers) {
          for (var h = 0; h < Asc.scope.__blitz.headers.length; h++) {
            var hCell = oWorksheet.GetCells(startRow, startCol + h);
            hCell.SetValue(
              String(Asc.scope.__blitz.headers[h] == null ? "" : Asc.scope.__blitz.headers[h])
            );
            try {
              hCell.SetBold(true);
            } catch (_e) {
              /* older API variants put SetBold on the range; fall through */
            }
          }
          rowOffset = 1;
        }
        for (var r = 0; r < Asc.scope.__blitz.rows.length; r++) {
          var row = Asc.scope.__blitz.rows[r];
          if (!Array.isArray(row)) continue;
          for (var c = 0; c < row.length; c++) {
            var cell = oWorksheet.GetCells(startRow + rowOffset + r, startCol + c);
            cell.SetValue(row[c] == null ? "" : row[c]);
          }
        }
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  /* ---- SLIDE (pptx) commands ------------------------------------ */

  function doAddSlide(reqId, cmd) {
    var title = String((cmd && cmd.title) || "");
    callWithArgs(
      { title: title },
      function () {
        var oPres = Api.GetPresentation();
        var slide = Api.CreateSlide();
        oPres.AddSlide(slide);
        if (Asc.scope.__blitz.title) {
          try {
            var master = oPres.GetMaster(0);
            var layout = master && master.GetLayout ? master.GetLayout(0) : null;
            if (layout) slide.ApplyLayout(layout);
          } catch (_e) {
            /* layout application failed — slide is still usable */
          }
        }
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  // High-level slide builder: creates N slides in one atomic callCommand.
  // Each slide descriptor is { title?: string, body?: string, bullets?: string[] }.
  // - `title` becomes a big centered text box near the top of the slide
  // - `bullets` becomes a vertically-stacked set of paragraphs (one per
  //   bullet) in a text box below the title
  // - `body` (if bullets not set) becomes a plain text box
  //
  // Positions are hard-coded in EMUs (English Metric Units, OnlyOffice's
  // coordinate unit): 914400 EMUs == 1 inch. A standard 16:9 slide is
  // 12192000 x 6858000 EMUs (~13.3" x 7.5"). Title is anchored near
  // 0.5"/0.5", body at 0.5"/1.5" with width 12" and height 5".
  function doWriteSlides(reqId, cmd) {
    var slides = Array.isArray(cmd.slides) ? cmd.slides : [];
    callWithArgs(
      { slides: slides },
      function () {
        var oPres = Api.GetPresentation();
        for (var i = 0; i < Asc.scope.__blitz.slides.length; i++) {
          var descr = Asc.scope.__blitz.slides[i] || {};
          var slide = Api.CreateSlide();
          oPres.AddSlide(slide);

          // Title text box (if title provided).
          if (descr.title) {
            var titleShape = Api.CreateShape(
              "textRect",
              11 * 914400,
              1 * 914400,
              Api.CreateNoFill(),
              Api.CreateStroke(0, Api.CreateNoFill())
            );
            titleShape.SetPosition(0.5 * 914400, 0.3 * 914400);
            var titleContent = titleShape.GetContent();
            var titleP = titleContent.GetElement(0);
            var titleRun = titleP.AddText(String(descr.title));
            try {
              titleRun.SetFontSize(36);
              titleRun.SetBold(true);
            } catch (_e) {
              /* font controls may not exist on this DS build */
            }
            slide.AddObject(titleShape);
          }

          // Body text box — bullets preferred, body string as fallback.
          var bodyLines = [];
          if (Array.isArray(descr.bullets) && descr.bullets.length > 0) {
            for (var b = 0; b < descr.bullets.length; b++) {
              bodyLines.push("• " + String(descr.bullets[b]));
            }
          } else if (descr.body) {
            bodyLines = String(descr.body).split(/\n+/);
          }
          if (bodyLines.length > 0) {
            var bodyShape = Api.CreateShape(
              "textRect",
              11 * 914400,
              5 * 914400,
              Api.CreateNoFill(),
              Api.CreateStroke(0, Api.CreateNoFill())
            );
            bodyShape.SetPosition(0.5 * 914400, 1.5 * 914400);
            var bodyContent = bodyShape.GetContent();
            // content starts with one empty paragraph; reuse it for line 0
            var firstP = bodyContent.GetElement(0);
            firstP.AddText(bodyLines[0]);
            for (var bl = 1; bl < bodyLines.length; bl++) {
              var p = Api.CreateParagraph();
              p.AddText(bodyLines[bl]);
              bodyContent.Push(p);
            }
            slide.AddObject(bodyShape);
          }
        }
      },
      false,
      function () {
        replyOk(reqId);
      }
    );
  }

  /* ---- Review comments (pptx) ----------------------------------- */

  // Moe's report review leaves ordinary slide comments, so they show in the
  // editor's own Comments pane and are saved with the file. Each item is
  // { slideIndex (0-based), text }. Markers are stacked down the left edge.
  function doAddSlideComments(reqId, cmd) {
    callWithArgs(
      {
        items: Array.isArray(cmd.comments) ? cmd.comments : [],
        author: String(cmd.author || "Moe"),
        userId: String(cmd.userId || "moe"),
      },
      function () {
        var oPres = Api.GetPresentation();
        // DS 9.4's ApiSlide.AddComment ignores the slide it is called on: it ends in CPresentation.AddComment, which
        // attaches the comment to the CURRENT slide — so every finding landed on whichever slide was on screen.
        // ApiSlide.Select() does nothing inside a command (it drives the thumbnails panel), so move the current slide
        // through the presentation itself, then put the analyst back on the slide they were reading.
        var oInner = oPres.Presentation;
        var goTo = function (idx) {
          if (oInner && typeof oInner.Set_CurPage === "function") oInner.Set_CurPage(idx);
        };
        var nBefore = oPres.GetCurSlideIndex();
        var perSlide = {};
        var added = 0;
        for (var i = 0; i < Asc.scope.__blitz.items.length; i++) {
          var it = Asc.scope.__blitz.items[i];
          var slide = oPres.GetSlideByIndex(it.slideIndex);
          if (!slide) continue;
          var k = (perSlide[it.slideIndex] = (perSlide[it.slideIndex] || 0) + 1);
          goTo(it.slideIndex);
          // Positions are EMU: 36000 per millimetre.
          var ok = slide.AddComment(
            6 * 36000,
            (6 + (k - 1) * 10) * 36000,
            String(it.text || ""),
            Asc.scope.__blitz.author,
            Asc.scope.__blitz.userId
          );
          if (ok !== false) added++;
        }
        goTo(nBefore);
        return added;
      },
      true,
      function (res) {
        if (typeof res !== "number") return replyErr(reqId, "command_failed");
        replyOk(reqId, { added: res });
      }
    );
  }

  // Replaces text on one slide, in text boxes and table cells. Formatting
  // inside the changed paragraph takes the first run's properties (the
  // presentation API cannot read text run by run). Matching tolerates
  // differences in spacing. Returns how many paragraphs changed.
  function doReplaceSlideText(reqId, cmd) {
    callWithArgs(
      {
        slideIndex: Number(cmd.slideIndex) || 0,
        find: String(cmd.find || ""),
        replace: String(cmd.replace == null ? "" : cmd.replace),
      },
      function () {
        var args = Asc.scope.__blitz;
        var squash = function (s) {
          return String(s).replace(/\s+/g, " ").trim();
        };
        var find = squash(args.find);
        if (!find) return 0;
        var changed = 0;
        var inContent = function (content) {
          if (!content || !content.GetElementsCount) return;
          var n = content.GetElementsCount();
          for (var k = 0; k < n; k++) {
            var p = content.GetElement(k);
            if (!p || !p.GetText) continue;
            var text = squash(p.GetText());
            if (text.indexOf(find) < 0) continue;
            var first = p.GetElementsCount && p.GetElementsCount() ? p.GetElement(0) : null;
            var pr = first && first.GetTextPr ? first.GetTextPr() : null;
            p.RemoveAllElements();
            var run = p.AddText(text.split(find).join(args.replace));
            if (pr && run && run.SetTextPr) run.SetTextPr(pr);
            changed++;
          }
        };
        var slide = Api.GetPresentation().GetSlideByIndex(args.slideIndex);
        if (!slide) return -1;
        var shapes = slide.GetAllShapes ? slide.GetAllShapes() : [];
        for (var i = 0; i < shapes.length; i++) {
          inContent(shapes[i].GetContent ? shapes[i].GetContent() : shapes[i].GetDocContent());
        }
        var tables = slide.GetAllTables ? slide.GetAllTables() : [];
        for (var t = 0; t < tables.length; t++) {
          for (var r = 0; ; r++) {
            var row = tables[t].GetRow(r);
            if (!row) break;
            for (var c = 0; c < row.GetCellsCount(); c++) inContent(row.GetCell(c).GetContent());
          }
        }
        return changed;
      },
      true,
      function (res) {
        if (typeof res !== "number") return replyErr(reqId, "command_failed");
        replyOk(reqId, { changed: res });
      }
    );
  }

  // [{ Id, Data: { Text, Time, UserName, QuoteText, Solved, Replies } }] —
  // the slide editor sends no user ids.
  function doGetComments(reqId) {
    window.Asc.plugin.executeMethod("GetAllComments", [], function (list) {
      replyOk(reqId, { comments: list || [] });
    });
  }

  // { text, reply, resolve } — adds Moe's reply to his open comment whose
  // text matches (first 80 characters, spaces squashed) and resolves it when
  // Moe made the edit. Matched by text because in DS 9.4's slide editor
  // ApiComment.GetId throws, and the ChangeComment plugin method crashes the
  // editor ("g_oTableId is not defined").
  function doReplyToComment(reqId, cmd) {
    callWithArgs(
      {
        text: String(cmd.text || ""),
        reply: String(cmd.reply || ""),
        resolve: !!cmd.resolve,
        author: String(cmd.author || "Moe"),
        userId: String(cmd.userId || "moe"),
      },
      function () {
        var args = Asc.scope.__blitz;
        var key = function (s) {
          return String(s).replace(/\s+/g, " ").trim().slice(0, 80);
        };
        var want = key(args.text);
        var comments = Api.GetPresentation().GetAllComments();
        for (var i = 0; i < comments.length; i++) {
          var c = comments[i];
          if (c.GetAuthorName() !== args.author || c.IsSolved() || key(c.GetText()) !== want) {
            continue;
          }
          c.AddReply(args.reply, args.author, args.userId);
          if (args.resolve) c.SetSolved(true);
          return true;
        }
        return false;
      },
      true,
      function (res) {
        if (typeof res !== "boolean") return replyErr(reqId, "command_failed");
        replyOk(reqId, { replied: res });
      }
    );
  }

  /* ---- Init & host channel -------------------------------------- */

  window.addEventListener(
    "message",
    function (e) {
      var data = e && e.data;
      if (!data || typeof data !== "object") return;
      if (data.source !== "blitz-oo-host") return;
      // Commands come from the Blitz page only (two frames up), never from another frame on the page: a command can
      // read the document's text and write to it.
      if (e.source !== getHostWindow()) return;
      dispatch(data);
    },
    false
  );

  // "Ask Moe" in the DOCX editor's right-click menu and toolbar. A click only tells the page; the page reads the
  // selection (readSelection) and puts it in Moe's message box as a quote. Nothing is sent to Moe from here.
  var ASK_MOE = "blitzAskMoe";
  var ASK_MOE_BUTTON = "blitzAskMoeButton";
  function askMoe() {
    postToHost({ type: "askMoe" });
  }
  function registerAskMoe(ed) {
    var p = window.Asc.plugin;
    if (ed !== "word" || typeof p.attachEvent !== "function") return;
    try {
      p.attachEvent("onContextMenuShow", function (options) {
        if (!options) return;
        p.executeMethod("AddContextMenuItem", [
          { guid: p.guid, items: [{ id: ASK_MOE, text: "Ask Moe" }] },
        ]);
      });
      if (typeof p.attachContextMenuClickEvent === "function")
        p.attachContextMenuClickEvent(ASK_MOE, askMoe);
      if (typeof p.attachToolbarMenuClickEvent === "function") {
        p.attachToolbarMenuClickEvent(ASK_MOE_BUTTON, askMoe);
        p.executeMethod("AddToolbarMenuItem", [
          {
            guid: p.guid,
            tabs: [
              {
                id: "home",
                text: "Home",
                items: [
                  {
                    id: ASK_MOE_BUTTON,
                    type: "big-button",
                    text: "Ask Moe",
                    hint: "Ask Moe about the selected text",
                    icons: "resources/ask-moe.svg",
                    lockInViewMode: false,
                  },
                ],
              },
            ],
          },
        ]);
      }
    } catch (_e) {
      /* an editor build without plugin menus: the page's own Ask Moe still works */
    }
  }

  // window.Asc.plugin lifecycle hooks. Fires once after plugins.js
  // has bootstrapped and the editor is ready to receive callCommand.
  window.Asc.plugin.init = function () {
    var ed =
      (window.Asc &&
        window.Asc.plugin &&
        window.Asc.plugin.info &&
        window.Asc.plugin.info.editorType) ||
      "word";
    registerAskMoe(ed);
    postToHost({ type: "ready", payload: { editorType: ed } });
  };

  window.Asc.plugin.button = function (id) {
    if (id === -1) window.Asc.plugin.executeCommand("close", "");
  };

  window.Asc.plugin.event_onDocumentContentReady = function () {
    postToHost({ type: "documentContentReady" });
  };
})();
