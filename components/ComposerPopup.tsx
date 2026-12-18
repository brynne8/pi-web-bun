"use client";

import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from "react";

interface Props extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  ref?: Ref<HTMLDivElement>;
  /** Fixed top area: a filter, scope switch, or title. Never scrolls with the list. */
  header?: ReactNode;
  /** Fixed bottom area: an action such as Manage models / Manage skills. */
  footer?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  bodyClassName?: string;
  bodyStyle?: CSSProperties;
  children: ReactNode;
}

/**
 * The shared shell for the composer's upward popups. A header and a footer
 * stay in place while only the list between them scrolls, so a menu action
 * (Manage models, Manage skills) is always reachable without scrolling.
 */
export function ComposerPopup({ ref, header, footer, bodyRef, bodyClassName, bodyStyle, children, className, ...rest }: Props) {
  return (
    <div className={`composer-popup${className ? ` ${className}` : ""}`} {...rest} ref={ref}>
      {header !== undefined && header !== null && header !== false && <div className="composer-popup-header">{header}</div>}
      <div ref={bodyRef} className={`composer-popup-body${bodyClassName ? ` ${bodyClassName}` : ""}`} style={bodyStyle}>{children}</div>
      {footer !== undefined && footer !== null && footer !== false && <div className="composer-popup-footer">{footer}</div>}
    </div>
  );
}
