"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePanelScroll, type ReadingProps } from "./panel-reading";
import type { ToolEntry } from "@/lib/tool-presets";
import type { Translate } from "@/lib/i18n/types";

interface Props extends ReadingProps {
  loading: boolean;
  tools: ToolEntry[] | null;
  translate: Translate;
}

interface ParameterField {
  name: string;
  type: string;
  description?: string;
  required: boolean;
  allowedValues?: string;
  defaultValue?: string;
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatSchemaType(schema: Record<string, unknown>): string {
  const variants = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null;
  if (variants) {
    return variants
      .map((variant) => variant && typeof variant === "object"
        ? formatSchemaType(variant as Record<string, unknown>)
        : "unknown")
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(" | ");
  }

  if (schema.const !== undefined) return formatValue(schema.const);
  if (Array.isArray(schema.enum) && schema.enum.length > 0 && schema.type === undefined) {
    return [...new Set(schema.enum.map((value) => value === null ? "null" : typeof value))].join(" | ");
  }

  const rawType = schema.type;
  const type = Array.isArray(rawType)
    ? rawType.filter((value): value is string => typeof value === "string").join(" | ")
    : typeof rawType === "string"
      ? rawType
      : typeof schema.$ref === "string"
        ? schema.$ref.split("/").pop() ?? "object"
        : "unknown";

  if (type === "array") {
    const items = schema.items;
    const itemType = items && typeof items === "object"
      ? formatSchemaType(items as Record<string, unknown>)
      : "unknown";
    return `${itemType}[]`;
  }
  return type;
}

export function getToolParameterFields(parameters?: Record<string, unknown>): ParameterField[] {
  if (!parameters || !parameters.properties || typeof parameters.properties !== "object") return [];
  const properties = parameters.properties as Record<string, unknown>;
  const required = new Set(
    Array.isArray(parameters.required)
      ? parameters.required.filter((value): value is string => typeof value === "string")
      : [],
  );

  return Object.entries(properties).map(([name, value]) => {
    const schema = value && typeof value === "object" ? value as Record<string, unknown> : {};
    return {
      name,
      type: formatSchemaType(schema),
      description: typeof schema.description === "string" ? schema.description : undefined,
      required: required.has(name),
      allowedValues: Array.isArray(schema.enum) ? schema.enum.map(formatValue).join(", ") : undefined,
      defaultValue: schema.default === undefined ? undefined : formatValue(schema.default),
    };
  });
}

export function ToolDefinitionsPanel({ loading, tools, translate, error, onRetry, readingRef }: Props) {
  // What the model is sent: under codemode's "only" mode the active built-in tools are reached
  // from scripts, and codemode's description lists them.
  const declaredTools = useMemo(
    () => tools?.filter((tool) => tool.active && !tool.declarationHidden) ?? null,
    [tools],
  );
  if (!declaredTools?.length || error) {
    return (
      <div role="status" className="tool-definitions-empty">
        {error ? translate("system.readError") : declaredTools ? translate("tools.noTools")
          : loading ? translate("tools.loading") : translate("tools.load")}
        {error && onRetry && <button type="button" onClick={onRetry}>{translate("system.retry")}</button>}
      </div>
    );
  }
  return <ToolReader tools={declaredTools} translate={translate} readingRef={readingRef} />;
}

function ToolReader({ tools, translate, readingRef }: Pick<Props, "translate" | "readingRef"> & { tools: ToolEntry[] }) {
  const [selectedName, setSelectedName] = useState(() => readingRef?.current.toolName);
  const selectedTool = tools.find((tool) => tool.name === selectedName) ?? tools[0];
  const fields = getToolParameterFields(selectedTool.parameters);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const scroll = usePanelScroll(readingRef, "toolTop");

  useLayoutEffect(() => {
    const state = readingRef?.current;
    if (state && state.toolName !== selectedTool.name) {
      state.toolName = selectedTool.name;
      state.toolTop = 0;
      if (scroll.current) scroll.current.scrollTop = 0;
    }
  }, [selectedTool.name, readingRef, scroll]);

  // Reveal the selection after opening and when the list changes axis at 560px.
  useLayoutEffect(() => {
    const button = selectedButton.current;
    const list = button?.parentElement;
    if (!button || !list) return;
    const reveal = () => {
      const item = button.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      if (item.left < box.left || item.right > box.right) list.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
      if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top - (box.height - item.height) / 2;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [selectedTool.name, tools]);

  return (
    <div className="tool-definitions-panel">
      <div className="tool-definitions-layout">
        <nav className="tool-definitions-sidebar" aria-label={translate("tools.title")}>
          <div className="tool-definitions-list">
            {tools.map((tool) => {
              const selected = tool.name === selectedTool.name;
              return (
                <button
                  key={tool.name}
                  type="button"
                  ref={selected ? selectedButton : null}
                  className={`tool-definitions-item${selected ? " selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() => {
                    if (selected) return;
                    setSelectedName(tool.name);
                    if (scroll.current) scroll.current.scrollTop = 0;
                  }}
                >
                  <code>{tool.name}</code>
                </button>
              );
            })}
          </div>
        </nav>

        <section className="tool-definition-detail" aria-label={translate("tools.details")}>
          <div className="tool-definition-scroll" ref={scroll} tabIndex={0}>
            <strong className="tool-definition-title">{selectedTool.name}</strong>
            {selectedTool.description && (
              <section className="tool-definition-section">
                <div className="tool-definition-section-label">{translate("tools.description")}</div>
                <div className="tool-definition-description">{selectedTool.description}</div>
              </section>
            )}

            <section className="tool-definition-section">
              <div className="tool-definition-section-label">
                <span>{translate("tools.parameters")}</span>
                <span>{translate("tools.parameterCount", { count: fields.length })}</span>
              </div>
              {fields.length > 0 ? (
                <div className="tool-definition-fields">
                  {fields.map((field) => (
                    <div className="tool-definition-field" key={field.name}>
                      <div className="tool-definition-field-name">
                        <code>{field.name}</code>
                        <span className={field.required ? "required" : undefined}>
                          {translate(field.required ? "tools.required" : "tools.optional")}
                        </span>
                      </div>
                      <div className="tool-definition-field-value">
                        <code className="tool-definition-type">{field.type}</code>
                        {field.description && <div>{field.description}</div>}
                        {field.allowedValues && (
                          <div className="tool-definition-meta">
                            {translate("tools.allowedValues")}: <code>{field.allowedValues}</code>
                          </div>
                        )}
                        {field.defaultValue !== undefined && (
                          <div className="tool-definition-meta">
                            {translate("tools.defaultValue")}: <code>{field.defaultValue}</code>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="tool-definition-no-parameters">{translate("tools.noParameters")}</div>
              )}
            </section>

            {selectedTool.promptGuidelines && selectedTool.promptGuidelines.length > 0 && (
              <section className="tool-definition-section">
                <div className="tool-definition-section-label">{translate("tools.guidelines")}</div>
                <ul className="tool-definition-guidelines">
                  {selectedTool.promptGuidelines.map((guideline, index) => (
                    <li key={`${selectedTool.name}:${index}`}>{guideline}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
