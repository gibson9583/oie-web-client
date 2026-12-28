// plugins/transformer-steps/web/plugin.tsx
import { ElementType } from "/core/element-types.js";
import { platform } from "@oie/web-shell";
import { isJavaBlank, iteratorName } from "/core/oie.js";
import { replacementPairs, replacementsToWire } from "/core/step-replacements.js";
var React = platform.React;
var SCOPES = [
  { value: "CHANNEL", label: "Channel Map" },
  { value: "CONNECTOR", label: "Connector Map" },
  { value: "GLOBAL_CHANNEL", label: "Global Channel Map" },
  { value: "GLOBAL", label: "Global Map" },
  { value: "RESPONSE", label: "Response Map" }
];
var CONDITIONS = [
  { value: "EXISTS", label: "Exists", presentTense: "exists" },
  { value: "NOT_EXIST", label: "Not Exist", presentTense: "does not exist" },
  { value: "EQUALS", label: "Equals", presentTense: "equals" },
  { value: "NOT_EQUAL", label: "Not Equal", presentTense: "does not equal" },
  { value: "CONTAINS", label: "Contains", presentTense: "contains" },
  { value: "NOT_CONTAIN", label: "Not Contain", presentTense: "does not contain" }
];
var BEHAVIORS = [
  { value: "REMOVE", label: "Remove the following" },
  { value: "REMOVE_ALL_EXCEPT", label: "Remove all except the following" },
  { value: "REMOVE_ALL", label: "Remove all" }
];
var CONDITION_USES_VALUES = /* @__PURE__ */ new Set(["EQUALS", "NOT_EQUAL", "CONTAINS", "NOT_CONTAIN"]);
var isBlank = (v) => v == null || String(v).trim() === "";
function stringListValues(value) {
  if (!value || typeof value !== "object") return [];
  const list = Array.isArray(value) ? value : "string" in value ? value.string : null;
  if (list == null) return [];
  return (Array.isArray(list) ? list : [list]).map((item) => String(item ?? ""));
}
function comparisonName(prefix, element) {
  const condition = CONDITIONS.find((option) => option.value === element.condition) ?? CONDITIONS[0];
  const field = `${prefix} "${element.field ?? ""}"`;
  if (!CONDITION_USES_VALUES.has(condition.value)) return `${field} ${condition.presentTense}`;
  const values = stringListValues(element.values).filter((value) => !isJavaBlank(value));
  if (values.length) return `${field} ${condition.presentTense} ${values.join(" or ")}`;
  if (condition.value === "EQUALS") return `${field} is blank`;
  if (condition.value === "NOT_EQUAL") return `${field} is not blank`;
  return `${field} ${condition.presentTense} ""`;
}
function checkedIdSet(value) {
  if (!value || typeof value !== "object") return /* @__PURE__ */ new Set();
  const list = value.int;
  if (list === null || list === void 0) return /* @__PURE__ */ new Set();
  return new Set((Array.isArray(list) ? list : [list]).map((v) => String(v)));
}
function idSetToMetaData(set, destinations) {
  const ordered = destinations.map((d) => String(d.metaDataId)).filter((id) => set.has(id));
  for (const id of set) if (!ordered.includes(id)) ordered.push(id);
  return ordered.length ? { int: ordered } : "";
}
function Field({ label, hint, children }) {
  const id = React.useId();
  return /* @__PURE__ */ React.createElement("div", { className: "field", ref: (host) => {
    const input = host?.querySelector("input,textarea,select");
    if (input && !input.closest("label") && !input.matches("[aria-label],[aria-labelledby]")) {
      input.setAttribute("aria-labelledby", id);
    }
  } }, /* @__PURE__ */ React.createElement("label", { id }, label), children, hint ? /* @__PURE__ */ React.createElement("div", { className: "hint" }, hint) : null);
}
function Select({ options, value, onChange }) {
  return /* @__PURE__ */ React.createElement("select", { value, onChange }, options.map((opt) => {
    const o = typeof opt === "object" ? opt : { value: opt, label: String(opt) };
    return /* @__PURE__ */ React.createElement("option", { key: String(o.value), value: o.value }, o.label);
  }));
}
function useRowActions({ selected, add, remove, label, disabled = false }) {
  const [rowRevision, invalidateRows] = React.useReducer((revision) => revision + 1, 0);
  const newButton = React.useRef(null);
  const selectedRow = React.useRef(null);
  const pending = React.useRef(null);
  React.useLayoutEffect(() => {
    if (!pending.current) return;
    const selector = pending.current === "add" ? "textarea,input" : "button";
    pending.current = null;
    (selectedRow.current?.querySelector(selector) ?? newButton.current)?.focus();
  });
  const deleteButton = /* @__PURE__ */ React.createElement(
    "button",
    {
      type: "button",
      className: "btn btn-sm btn-danger",
      disabled: disabled || selected < 0,
      "aria-label": label && `Delete ${label}`,
      "aria-description": selected >= 0 ? `Row ${selected + 1}` : void 0,
      onClick: (event) => {
        event.stopPropagation();
        pending.current = "remove";
        invalidateRows();
        remove();
      }
    },
    "Delete"
  );
  const toolbar = /* @__PURE__ */ React.createElement("div", { className: "flex gap-2 mb-1.5" }, /* @__PURE__ */ React.createElement(
    "button",
    {
      type: "button",
      className: "btn btn-sm",
      ref: newButton,
      disabled,
      "aria-label": label && `New ${label}`,
      onClick: () => {
        pending.current = "add";
        add();
      }
    },
    "New"
  ), selected < 0 && deleteButton);
  return { rowRevision, selectedRow, deleteButton, toolbar };
}
function ExpressionTable({ label, value, condition, keep = Boolean, onChange }) {
  const draftRows = (rows2) => rows2.flatMap((text, index) => keep(text) ? [] : [{ index, text }]);
  const [drafts, setDrafts] = React.useState(() => draftRows(stringListValues(value)));
  const rows = stringListValues(value).filter(keep);
  for (const { index, text } of drafts) rows.splice(index, 0, text);
  const [selected, setSelected] = React.useState(-1);
  const disabled = condition !== void 0 && !CONDITION_USES_VALUES.has(condition);
  React.useEffect(() => {
    setSelected(-1);
  }, [condition]);
  const change = (next) => {
    setDrafts(draftRows(next));
    const saved = next.filter(keep);
    onChange(saved.length ? { string: saved } : "");
  };
  const { rowRevision, selectedRow, deleteButton, toolbar } = useRowActions({
    selected: selected < rows.length ? selected : -1,
    disabled,
    label: label.toLowerCase(),
    add: () => {
      setSelected(rows.length);
      change([...rows, ""]);
    },
    remove: () => {
      change(rows.filter((_, i) => i !== selected));
      setSelected(Math.min(selected, rows.length - 2));
    }
  });
  return /* @__PURE__ */ React.createElement(React.Fragment, null, toolbar, /* @__PURE__ */ React.createElement("div", { className: "dt-wrap border border-line rounded max-h-[162px]" }, /* @__PURE__ */ React.createElement("table", { className: "dt" }, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("th", { className: "w-[76px]", scope: "col" }, "Action"), /* @__PURE__ */ React.createElement("th", { scope: "col" }, label))), /* @__PURE__ */ React.createElement("tbody", { key: rowRevision }, rows.map((text, i) => /* @__PURE__ */ React.createElement("tr", { key: i, className: i === selected ? "selected" : void 0, ref: i === selected ? selectedRow : null }, /* @__PURE__ */ React.createElement("td", null, i === selected && deleteButton), /* @__PURE__ */ React.createElement("td", null, /* @__PURE__ */ React.createElement(
    "textarea",
    {
      rows: 1,
      spellCheck: false,
      disabled,
      "aria-label": `${label} ${i + 1}`,
      value: text,
      onFocus: () => setSelected(i),
      onChange: (e) => change(rows.map((entry, index) => index === i ? e.target.value : entry))
    }
  ))))))));
}
function useRerender() {
  const [, force] = React.useReducer((x) => x + 1, 0);
  return force;
}
function CodeEditorIsland({ value, minHeight, fill, onChange }) {
  const hostRef = React.useRef(null);
  const editorRef = React.useRef(null);
  React.useEffect(() => {
    const editor = platform.createCodeEditor({
      value: value ?? "",
      minHeight,
      popoutable: true,
      // full-screen code view; the transformer editor moves its
      popoutTitle: "JavaScript",
      // Reference/Templates/Trees panel in (oie:code-view)
      onChange
    });
    editorRef.current = editor;
    if (fill) {
      editor.el.style.flex = "1";
      editor.el.style.minHeight = "0";
    }
    hostRef.current.appendChild(editor.el);
    return () => {
      if (editor.el && editor.el.parentNode) editor.el.parentNode.removeChild(editor.el);
      editorRef.current = null;
    };
  }, []);
  return /* @__PURE__ */ React.createElement("div", { ref: hostRef, style: fill ? { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" } : void 0 });
}
function ScriptEditor({ element, onChange }) {
  return /* @__PURE__ */ React.createElement(Field, { label: "Script" }, /* @__PURE__ */ React.createElement(
    CodeEditorIsland,
    {
      value: element.script ?? "",
      minHeight: "260px",
      fill: true,
      onChange: (value) => {
        element.script = value;
        onChange();
      }
    }
  ));
}
function ScriptPathEditor({ element, onChange }) {
  const force = useRerender();
  return /* @__PURE__ */ React.createElement(
    Field,
    {
      label: "Script Path",
      hint: "Path to a JavaScript file on the server \u2014 its contents are loaded when the channel is deployed"
    },
    /* @__PURE__ */ React.createElement(
      "input",
      {
        type: "text",
        placeholder: "/opt/scripts/example.js",
        value: element.scriptPath ?? "",
        onChange: (e) => {
          element.scriptPath = e.target.value;
          onChange();
          force();
        }
      }
    )
  );
}
function emptyIteratorProperties(newFilter = false) {
  return {
    target: "",
    indexVariable: "i",
    prefixSubstitutions: "",
    children: "",
    ...newFilter ? { intersectIterations: false, breakEarly: true } : {}
  };
}
function makeIteratorEditor(isRule) {
  const type = isRule ? ElementType.IteratorRule : ElementType.IteratorStep;
  const childNoun = isRule ? "rule" : "step";
  function IteratorEditor({ element, onChange, onRenameIteratorIndex }) {
    const force = useRerender();
    if (!element.properties || typeof element.properties !== "object") {
      element.properties = emptyIteratorProperties();
    }
    const props = element.properties;
    const [index, setIndex] = React.useState(() => props.indexVariable ?? "i");
    const [indexError, setIndexError] = React.useState("");
    const updateName = () => {
      element.name = iteratorName(element, isJavaBlank(props.target) ? "..." : props.target);
      onChange();
      force();
    };
    return /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement(
      Field,
      {
        label: "Iterate On (target)",
        hint: "E4X XML node list or JavaScript array to iterate over"
      },
      /* @__PURE__ */ React.createElement(
        "input",
        {
          type: "text",
          placeholder: "msg['OBX']",
          value: props.target ?? "",
          onChange: (e) => {
            props.target = e.target.value;
            updateName();
          }
        }
      )
    ), /* @__PURE__ */ React.createElement(
      Field,
      {
        label: "Index Variable",
        hint: indexError || "Press Enter or leave this field to apply the change."
      },
      /* @__PURE__ */ React.createElement(
        "input",
        {
          type: "text",
          value: index,
          "aria-invalid": !!indexError,
          onChange: (e) => {
            setIndex(e.target.value);
            setIndexError("");
          },
          onBlur: (e) => {
            setIndexError(onRenameIteratorIndex(element, e.target.value));
            force();
          },
          onKeyDown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }
        }
      )
    ), isRule && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement(Field, { label: "Accept Message If" }, /* @__PURE__ */ React.createElement(
      "select",
      {
        "aria-label": "Accept Message If",
        value: String(props.intersectIterations ?? false),
        onChange: (e) => {
          props.intersectIterations = e.target.value === "true";
          updateName();
        }
      },
      /* @__PURE__ */ React.createElement("option", { value: "false" }, "At least one of the iterations returns true"),
      /* @__PURE__ */ React.createElement("option", { value: "true" }, "All of the iterations return true")
    )), /* @__PURE__ */ React.createElement(Field, { label: "Break Early" }, /* @__PURE__ */ React.createElement(
      "select",
      {
        "aria-label": "Break Early",
        value: String(props.breakEarly ?? false),
        onChange: (e) => {
          props.breakEarly = e.target.value === "true";
          onChange();
          force();
        }
      },
      /* @__PURE__ */ React.createElement("option", { value: "true" }, "Yes"),
      /* @__PURE__ */ React.createElement("option", { value: "false" }, "No")
    ))), /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(
      Field,
      {
        label: "Prefix Substitutions",
        hint: "Dragging a field into a child inserts the index variable after a matching prefix."
      },
      /* @__PURE__ */ React.createElement(
        ExpressionTable,
        {
          label: "Prefix",
          value: props.prefixSubstitutions,
          keep: (prefix) => !isJavaBlank(prefix),
          onChange: (value) => {
            props.prefixSubstitutions = value;
            onChange();
            force();
          }
        }
      )
    ))), /* @__PURE__ */ React.createElement("div", { className: "text-text-faint pt-2.5 px-0 pb-0 text-[10px]" }, `Child ${childNoun}s appear nested under this Iterator in the ${childNoun} list. Add a ${childNoun} while a child is selected, or right-click a ${childNoun} and choose "Assign To Iterator".`));
  }
  return {
    label: "Iterator",
    nameEditable: false,
    create: () => ({
      __type: type,
      name: iteratorName({ __type: type }, "..."),
      enabled: true,
      ...isRule ? { operator: "AND" } : null,
      properties: emptyIteratorProperties(isRule)
    }),
    validate: (el) => {
      const p = el.properties || {};
      let m = "";
      if (isBlank(p.target)) m += "The iteration target expression cannot be blank.\n";
      if (isBlank(p.indexVariable)) m += "The iteration index variable cannot be blank.\n";
      return m.trim();
    },
    component: IteratorEditor
  };
}
function StringReplacementEditor({ element, onChange }) {
  const [rows, setRows] = React.useState(() => replacementPairs(element));
  const [selected, setSelected] = React.useState(-1);
  const commit = (next) => {
    element.replacements = replacementsToWire(next);
    setRows(next);
    onChange();
  };
  const edit = (index, side, value) => {
    const next = rows.map((row) => [...row]);
    next[index][side] = value;
    commit(next);
  };
  const { rowRevision, selectedRow, deleteButton, toolbar } = useRowActions({
    selected: selected < rows.length ? selected : -1,
    add: () => {
      commit([...rows, ["", ""]]);
      setSelected(rows.length);
    },
    remove: () => {
      const next = rows.filter((_, i) => i !== selected);
      commit(next);
      setSelected(Math.min(selected, next.length - 1));
    }
  });
  return /* @__PURE__ */ React.createElement("div", { className: "span-2 mt-2 min-w-0", role: "group", "aria-label": "String Replacement" }, /* @__PURE__ */ React.createElement(Field, { label: "String Replacement" }, toolbar, /* @__PURE__ */ React.createElement("div", { className: "dt-wrap border border-line rounded max-h-[260px]" }, /* @__PURE__ */ React.createElement("table", { className: "dt w-full table-fixed", "aria-label": "String replacements" }, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("th", { className: "w-[76px]", scope: "col" }, "Action"), /* @__PURE__ */ React.createElement("th", { scope: "col" }, "Regular Expression"), /* @__PURE__ */ React.createElement("th", { scope: "col" }, "Replace With"))), /* @__PURE__ */ React.createElement("tbody", { key: rowRevision }, rows.length ? rows.map((row, i) => /* @__PURE__ */ React.createElement(
    "tr",
    {
      key: i,
      className: selected === i ? "selected" : void 0,
      ref: selected === i ? selectedRow : null,
      onClick: () => setSelected(i)
    },
    /* @__PURE__ */ React.createElement("td", null, selected === i && deleteButton),
    row.map((value, side) => /* @__PURE__ */ React.createElement("td", { key: side }, /* @__PURE__ */ React.createElement(
      "input",
      {
        type: "text",
        spellCheck: false,
        "aria-label": `${side === 0 ? "Regular Expression" : "Replace With"} ${i + 1}`,
        value,
        onFocus: () => setSelected(i),
        onChange: (e) => edit(i, side, e.target.value)
      }
    )))
  )) : /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 3 }, /* @__PURE__ */ React.createElement("span", { className: "text-text-faint" }, "No replacements \u2014 use New"))))))));
}
function MapperEditor({ element, onChange }) {
  const force = useRerender();
  return /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "Variable" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.variable ?? "",
      onChange: (e) => {
        element.variable = e.target.value;
        element.name = element.variable;
        onChange();
        force();
      }
    }
  )), /* @__PURE__ */ React.createElement(Field, { label: "Add to" }, /* @__PURE__ */ React.createElement(
    Select,
    {
      options: SCOPES,
      value: element.scope || "CHANNEL",
      onChange: (e) => {
        element.scope = e.target.value;
        onChange();
        force();
      }
    }
  )), /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Mapping" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.mapping ?? "",
      onChange: (e) => {
        element.mapping = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement("div", { className: "span-2 mt-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Default Value" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.defaultValue ?? "",
      onChange: (e) => {
        element.defaultValue = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement(StringReplacementEditor, { element, onChange }));
}
function MessageBuilderEditor({ element, onChange }) {
  const force = useRerender();
  return /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Message Segment" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      "data-message-segment": true,
      type: "text",
      placeholder: "tmp['MSH']['MSH.3']['MSH.3.1']",
      value: element.messageSegment ?? "",
      onChange: (e) => {
        element.messageSegment = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Mapping" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.mapping ?? "",
      onChange: (e) => {
        element.mapping = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Default Value" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.defaultValue ?? "",
      onChange: (e) => {
        element.defaultValue = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement(StringReplacementEditor, { element, onChange }));
}
function XsltEditor({ element, onChange }) {
  const force = useRerender();
  return /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "Source XML String" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      placeholder: "msg",
      value: element.sourceXml ?? "",
      onChange: (e) => {
        element.sourceXml = e.target.value;
        onChange();
        force();
      }
    }
  )), /* @__PURE__ */ React.createElement(Field, { label: "Result Variable" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      value: element.resultVariable ?? "",
      onChange: (e) => {
        element.resultVariable = e.target.value;
        onChange();
        force();
      }
    }
  ))), /* @__PURE__ */ React.createElement(Field, { label: "XSLT Template" }, /* @__PURE__ */ React.createElement(
    CodeEditorIsland,
    {
      value: element.template ?? "",
      minHeight: "220px",
      onChange: (value) => {
        element.template = value;
        onChange();
      }
    }
  )));
}
var dsfUid = 0;
function DestinationSetFilterEditor({ element, onChange, destinations }) {
  const force = useRerender();
  const uid = React.useMemo(() => ++dsfUid, []);
  const dests = Array.isArray(destinations) ? destinations : [];
  const behavior = element.behavior || "REMOVE";
  const condition = element.condition || "EXISTS";
  const checked = checkedIdSet(element.metaDataIds);
  const updateName = () => {
    element.name = comparisonName("Filter destination(s) if", element);
    onChange();
    force();
  };
  const listDisabled = behavior === "REMOVE_ALL";
  const setChecked = (next) => {
    element.metaDataIds = idSetToMetaData(next, dests);
    onChange();
    force();
  };
  const toggleId = (id, on) => {
    const next = new Set(checked);
    if (on) next.add(String(id));
    else next.delete(String(id));
    setChecked(next);
  };
  const selectAll = () => setChecked(new Set(dests.map((d) => String(d.metaDataId))));
  const deselectAll = () => setChecked(/* @__PURE__ */ new Set());
  return /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "Behavior" }, /* @__PURE__ */ React.createElement(
    Select,
    {
      options: BEHAVIORS,
      value: behavior,
      onChange: (e) => {
        element.behavior = e.target.value;
        onChange();
        force();
      }
    }
  )), /* @__PURE__ */ React.createElement(Field, { label: "Field" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      placeholder: "msg['PID']['PID.3']['PID.3.1'].toString()",
      value: element.field ?? "",
      onChange: (e) => {
        element.field = e.target.value;
        updateName();
      }
    }
  )), /* @__PURE__ */ React.createElement("div", { className: "span-2 mt-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Destinations" }, /* @__PURE__ */ React.createElement("div", { className: "flex gap-2 mb-1.5" }, /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn btn-sm", disabled: listDisabled, onClick: selectAll }, "Select All"), /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn btn-sm", disabled: listDisabled, onClick: deselectAll }, "Deselect All")), /* @__PURE__ */ React.createElement(
    "div",
    {
      className: "dt-wrap border border-line rounded max-h-[162px]",
      style: listDisabled ? { opacity: 0.5, pointerEvents: "none" } : void 0
    },
    /* @__PURE__ */ React.createElement("table", { className: "dt" }, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("th", { className: "w-[38px]" }), /* @__PURE__ */ React.createElement("th", null, "Name"), /* @__PURE__ */ React.createElement("th", { className: "w-[63px]" }, "Id"))), /* @__PURE__ */ React.createElement("tbody", null, dests.length ? dests.map((d) => {
      const id = String(d.metaDataId);
      return /* @__PURE__ */ React.createElement("tr", { key: id }, /* @__PURE__ */ React.createElement("td", { className: "text-center" }, /* @__PURE__ */ React.createElement(
        "input",
        {
          type: "checkbox",
          checked: checked.has(id),
          disabled: listDisabled,
          onChange: (e) => toggleId(id, e.target.checked)
        }
      )), /* @__PURE__ */ React.createElement("td", null, d.name || `Destination ${id}`), /* @__PURE__ */ React.createElement("td", { className: "num" }, id));
    }) : /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 3 }, /* @__PURE__ */ React.createElement("span", { className: "text-text-faint" }, "No destinations on this channel")))))
  ))), /* @__PURE__ */ React.createElement("div", { className: "span-2 mt-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Condition" }, /* @__PURE__ */ React.createElement("div", { className: "radio-group inline-row" }, CONDITIONS.map((opt) => /* @__PURE__ */ React.createElement("label", { className: "check", key: opt.value }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "radio",
      name: `dsf-condition-${uid}`,
      checked: condition === opt.value,
      onChange: () => {
        element.condition = opt.value;
        updateName();
      }
    }
  ), opt.label))))), /* @__PURE__ */ React.createElement("div", { className: "span-2 mt-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Values" }, /* @__PURE__ */ React.createElement(
    ExpressionTable,
    {
      label: "Value",
      value: element.values,
      condition,
      onChange: (value) => {
        element.values = value;
        updateName();
      }
    }
  ))));
}
function RuleBuilderEditor({ element, onChange }) {
  const force = useRerender();
  const updateName = () => {
    element.name = comparisonName("Accept message if", element);
    onChange();
    force();
  };
  return /* @__PURE__ */ React.createElement("div", { className: "form-grid" }, /* @__PURE__ */ React.createElement(Field, { label: "Field" }, /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "text",
      placeholder: "msg['MSH']['MSH.9']['MSH.9.1'].toString()",
      value: element.field ?? "",
      onChange: (e) => {
        element.field = e.target.value;
        updateName();
      }
    }
  )), /* @__PURE__ */ React.createElement(Field, { label: "Condition" }, /* @__PURE__ */ React.createElement(
    Select,
    {
      options: CONDITIONS,
      value: element.condition || "EXISTS",
      onChange: (e) => {
        element.condition = e.target.value;
        updateName();
      }
    }
  )), /* @__PURE__ */ React.createElement("div", { className: "span-2" }, /* @__PURE__ */ React.createElement(Field, { label: "Values" }, /* @__PURE__ */ React.createElement(
    ExpressionTable,
    {
      label: "Value",
      value: element.values,
      condition: element.condition || "EXISTS",
      onChange: (value) => {
        element.values = value;
        updateName();
      }
    }
  ))));
}
function register(platform2) {
  platform2.registerStepType(ElementType.JavaScriptStep, {
    label: "JavaScript",
    create: () => ({
      __type: ElementType.JavaScriptStep,
      name: "",
      enabled: true,
      script: "// Write your JavaScript here\n"
    }),
    component: ScriptEditor
  });
  platform2.registerStepType(ElementType.Mapper, {
    label: "Mapper",
    nameEditable: false,
    create: () => ({
      __type: ElementType.Mapper,
      name: "",
      enabled: true,
      variable: "",
      mapping: "",
      defaultValue: "",
      replacements: "",
      scope: "CHANNEL"
    }),
    validate: (el) => isBlank(el.variable) ? "The variable name cannot be blank." : "",
    component: MapperEditor
  });
  platform2.registerStepType(ElementType.MessageBuilder, {
    label: "Message Builder",
    create: () => ({
      __type: ElementType.MessageBuilder,
      name: "",
      enabled: true,
      messageSegment: "",
      mapping: "",
      defaultValue: "",
      replacements: ""
    }),
    validate: (el) => isBlank(el.messageSegment) ? "The message segment value cannot be blank." : "",
    component: MessageBuilderEditor
  });
  platform2.registerStepType(ElementType.Xslt, {
    label: "XSLT Step",
    create: () => ({
      __type: ElementType.Xslt,
      name: "",
      enabled: true,
      sourceXml: "",
      resultVariable: "",
      template: "",
      useCustomFactory: false,
      customFactory: ""
    }),
    validate: (el) => {
      let m = "";
      if (isBlank(el.sourceXml)) m += "The source XML string cannot be blank.\n";
      if (isBlank(el.resultVariable)) m += "The result variable cannot be blank.\n";
      return m.trim();
    },
    component: XsltEditor
  });
  platform2.registerStepType(ElementType.DestinationSetFilter, {
    label: "Destination Set Filter",
    nameEditable: false,
    // Only available on the source transformer (DestinationSetFilterPlugin
    // .onlySourceConnector()); destinations/response transformers exclude it.
    onlySource: true,
    create: () => ({
      __type: ElementType.DestinationSetFilter,
      name: "",
      enabled: true,
      behavior: "REMOVE",
      metaDataIds: "",
      field: "",
      condition: "EXISTS",
      values: ""
    }),
    validate: (el) => isBlank(el.field) ? "The field cannot be blank." : "",
    component: DestinationSetFilterEditor
  });
  platform2.registerStepType(ElementType.ExternalScriptStep, {
    label: "External Script",
    create: () => ({
      __type: ElementType.ExternalScriptStep,
      name: "",
      enabled: true,
      scriptPath: ""
    }),
    validate: (el) => isBlank(el.scriptPath) ? "The script path cannot be blank." : "",
    component: ScriptPathEditor
  });
  platform2.registerStepType(ElementType.IteratorStep, makeIteratorEditor(false));
  platform2.registerRuleType(ElementType.JavaScriptRule, {
    label: "JavaScript",
    create: () => ({
      __type: ElementType.JavaScriptRule,
      name: "",
      enabled: true,
      operator: "AND",
      script: "// Return true to accept the message, false to filter it\nreturn true;"
    }),
    component: ScriptEditor
  });
  platform2.registerRuleType(ElementType.RuleBuilder, {
    label: "Rule Builder",
    nameEditable: false,
    create: () => ({
      __type: ElementType.RuleBuilder,
      name: "",
      enabled: true,
      operator: "AND",
      field: "",
      condition: "EXISTS",
      values: ""
    }),
    validate: (el) => isBlank(el.field) ? "The field cannot be blank." : "",
    component: RuleBuilderEditor
  });
  platform2.registerRuleType(ElementType.ExternalScriptRule, {
    label: "External Script",
    create: () => ({
      __type: ElementType.ExternalScriptRule,
      name: "",
      enabled: true,
      operator: "AND",
      scriptPath: ""
    }),
    validate: (el) => isBlank(el.scriptPath) ? "The script path cannot be blank." : "",
    component: ScriptPathEditor
  });
  platform2.registerRuleType(ElementType.IteratorRule, makeIteratorEditor(true));
}
export {
  register
};
