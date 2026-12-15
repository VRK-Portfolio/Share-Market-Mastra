"use client";

import {
  Button as HeroButton,
  Checkbox as HeroCheckbox,
  ComboBox as HeroComboBox,
  Input as HeroInput,
  Label,
  ListBox,
  Modal,
  NumberField as HeroNumberField,
  Select,
  Toast,
} from "@heroui/react";
import { createContext, useContext } from "react";
import type { ComponentProps, ReactNode } from "react";

const DisabledContext = createContext(false);

export function ToastNotifications() {
  return <Toast.Provider placement="top end" className="z-[90]" />;
}

export function Fieldset({ disabled, children, ...props }: ComponentProps<"fieldset">) {
  const inheritedDisabled = useContext(DisabledContext);
  const isDisabled = disabled || inheritedDisabled;
  return <DisabledContext value={isDisabled}><fieldset {...props} disabled={isDisabled}>{children}</fieldset></DisabledContext>;
}

export function Input({ disabled, ...props }: ComponentProps<typeof HeroInput>) {
  const inheritedDisabled = useContext(DisabledContext);
  return <HeroInput {...props} disabled={disabled || inheritedDisabled} />;
}

export function NumberField({ label, className = "", isDisabled, ...props }: Omit<ComponentProps<typeof HeroNumberField>, "children" | "className"> & {
  label: string;
  className?: string;
}) {
  const inheritedDisabled = useContext(DisabledContext);
  return <HeroNumberField {...props} isDisabled={isDisabled || inheritedDisabled} className={`min-w-0 ${className}`}>
    <Label className="field-label">{label}</Label>
    <HeroNumberField.Group className="field w-full grid-cols-[1.75rem_minmax(0,1fr)_1.75rem] px-0">
      <HeroNumberField.DecrementButton className="w-7" />
      <HeroNumberField.Input className="w-full px-2 text-sm" />
      <HeroNumberField.IncrementButton className="w-7" />
    </HeroNumberField.Group>
  </HeroNumberField>;
}

export function ComboBoxField({ isDisabled, ...props }: ComponentProps<typeof HeroComboBox>) {
  const inheritedDisabled = useContext(DisabledContext);
  return <HeroComboBox {...props} isDisabled={isDisabled || inheritedDisabled} />;
}

type ButtonProps = Omit<ComponentProps<typeof HeroButton>, "className"> & {
  className?: string;
  disabled?: boolean;
};

export function Button({ className = "", disabled, isDisabled, variant = "tertiary", ...props }: ButtonProps) {
  const inheritedDisabled = useContext(DisabledContext);
  return <HeroButton {...props} variant={variant} isDisabled={disabled || isDisabled || inheritedDisabled} className={`terminal-button ${className}`} />;
}

type SelectFieldProps = {
  label?: string;
  "aria-label"?: string;
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  children: ReactNode;
};

export function SelectField({ label, value, onChange, disabled, className = "", triggerClassName = "", children, ...props }: SelectFieldProps) {
  const inheritedDisabled = useContext(DisabledContext);
  return <Select {...props} value={value} onChange={key => { if (key !== null) onChange(String(key)); }}
    isDisabled={disabled || inheritedDisabled} className={`terminal-select ${className}`}>
    {label && <Label className="field-label">{label}</Label>}
    <Select.Trigger className={`field ${triggerClassName}`}>
      <Select.Value className="min-w-0 truncate" />
      <Select.Indicator className="size-4 shrink-0 text-muted" />
    </Select.Trigger>
    <Select.Popover className="terminal-overlay max-h-72 overflow-y-auto">
      <ListBox className="p-1">{children}</ListBox>
    </Select.Popover>
  </Select>;
}

export function Checkbox({ children, className = "", isDisabled, ...props }: Omit<ComponentProps<typeof HeroCheckbox>, "children" | "className"> & {
  children: ReactNode;
  className?: string;
}) {
  const inheritedDisabled = useContext(DisabledContext);
  return <HeroCheckbox {...props} isDisabled={isDisabled || inheritedDisabled} className={`terminal-checkbox ${className}`}>
    <HeroCheckbox.Content className="items-start">
      <HeroCheckbox.Control className="mt-0.5 shrink-0"><HeroCheckbox.Indicator /></HeroCheckbox.Control>
      <Label className="text-xs leading-relaxed text-foreground">{children}</Label>
    </HeroCheckbox.Content>
  </HeroCheckbox>;
}

export function Dialog({ open, onOpenChange, children, className = "", dismissable = true, ...props }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  className?: string;
  dismissable?: boolean;
  "aria-labelledby": string;
}) {
  return <Modal.Backdrop isOpen={open} onOpenChange={onOpenChange} isDismissable={dismissable} isKeyboardDismissDisabled={!dismissable} className="terminal-backdrop">
    <Modal.Container size="lg" placement="center" scroll="inside" className={`terminal-dialog-container ${className}`}>
      <Modal.Dialog {...props} className="terminal-dialog">{children}</Modal.Dialog>
    </Modal.Container>
  </Modal.Backdrop>;
}

export const SelectItem = ListBox.Item;
