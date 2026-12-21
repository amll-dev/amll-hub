import { useState, type ReactNode } from 'react';

export interface ApiTooltipProps {
  content: ReactNode;
  required?: boolean;
  children: ReactNode;
  placement?: 'top' | 'bottom' | 'left' | 'right';
}

export function ApiTooltip({ content, required, children, placement = 'top' }: ApiTooltipProps) {
  const [visible, setVisible] = useState(false);

  if (!content) return <>{children}</>;

  return (
    <div
      className="amll-tooltip-wrapper"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
    >
      {children}
      {visible && (
        <div className={`amll-tooltip-bubble placement-${placement}`} role="tooltip">
          {required !== undefined && (
            <span className={`tooltip-badge ${required ? 'required' : 'optional'}`}>
              {required ? '必填' : '可选'}
            </span>
          )}
          <span className="tooltip-content">{content}</span>
        </div>
      )}
    </div>
  );
}
