import { Children, Fragment, isValidElement, useMemo, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** 与原生 change 事件形状一致，调用方仍可写 e.target.value */
interface SelectChangeEvent {
  target: { value: string };
  currentTarget: { value: string };
}

interface SelectOption {
  value: string;
  label: ReactNode;
  disabled: boolean;
}

interface SelectProps {
  value?: string;
  onChange?: (event: SelectChangeEvent) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  title?: string;
  placeholder?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  children?: ReactNode;
}

/** 摊平 <option> 子节点，保留原有写法，不用改成 options 数组 */
function collectOptions(children: ReactNode, options: SelectOption[]) {
  Children.forEach(children, (child) => {
    if (
      !isValidElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>(child)
    ) {
      return;
    }
    if (child.type === Fragment) {
      collectOptions(child.props.children, options);
      return;
    }
    const { value, disabled, children: label } = child.props;
    options.push({
      value: value === undefined ? String(label ?? '') : String(value),
      label,
      disabled: Boolean(disabled),
    });
  });
  return options;
}

/**
 * 下拉选择：触发器是普通按钮，弹层用自定义样式渲染，
 * 避免原生 <select> 弹出的系统菜单无法跟随站点主题。
 */
function Select({
  value,
  onChange,
  disabled,
  className,
  children,
  placeholder,
  id,
  title,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: SelectProps) {
  const options = useMemo(() => collectOptions(children, []), [children]);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          title={title}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'group inline-flex h-8 items-center justify-between gap-2 rounded-md border border-input bg-card px-2 text-left text-sm text-foreground transition-colors',
            'hover:border-ink-3/40 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30',
            'data-[state=open]:border-primary data-[state=open]:ring-2 data-[state=open]:ring-ring/20',
            'disabled:cursor-not-allowed disabled:opacity-50 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
            className
          )}
        >
          <span className={cn('min-w-0 truncate', !selected && 'text-ink-3')}>
            {selected?.label ?? placeholder ?? ''}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-ink-3 transition-transform duration-150 group-data-[state=open]:rotate-180" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 min-w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto p-1"
      >
        <DropdownMenuRadioGroup
          value={selectedIndex >= 0 ? String(selectedIndex) : undefined}
          onValueChange={(next) => {
            const option = options[Number(next)];
            if (!option) return;
            onChange?.({ target: { value: option.value }, currentTarget: { value: option.value } });
          }}
        >
          {options.map((option, index) => (
            <DropdownMenuRadioItem
              key={`${option.value}-${index}`}
              value={String(index)}
              disabled={option.disabled}
              className="py-1.5 pl-2.5 pr-8 text-sm data-[state=checked]:font-medium data-[state=checked]:text-primary"
            >
              <span className="truncate">{option.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { Select };
