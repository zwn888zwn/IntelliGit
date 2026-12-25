// Custom checkbox styled to match VS Code's native checkboxes.
// Replaces Chakra's Checkbox to use theme colors without changing tree indentation.

import React, { useRef, useEffect } from "react";

interface Props {
    isChecked: boolean;
    disabled?: boolean;
    isIndeterminate?: boolean;
    onChange: () => void;
    inputTestId?: string;
    inputId?: string;
}

const SIZE = 14;
const BORDER_RADIUS = 3;
const UNCHECKED_BG = "transparent";
const UNCHECKED_BORDER = "var(--vscode-contrastBorder, color-mix(in srgb, var(--vscode-foreground) 52%, transparent))";
const CHECKED_BG = "var(--vscode-button-background)";
const CHECKED_BORDER = "var(--vscode-contrastBorder, var(--vscode-button-background))";
const CHECK_COLOR = "var(--vscode-button-foreground)";

function VscCheckboxInner({
    isChecked,
    disabled,
    isIndeterminate,
    onChange,
    inputTestId,
    inputId,
}: Props): React.ReactElement {
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (inputRef.current) {
            inputRef.current.indeterminate = !!isIndeterminate;
        }
    }, [isIndeterminate]);

    const filled = isChecked || isIndeterminate;

    return (
        <span
            style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: SIZE,
                height: SIZE,
                flexShrink: 0,
            }}
        >
            <input
                ref={inputRef}
                type="checkbox"
                id={inputId}
                data-testid={inputTestId}
                checked={isChecked}
                disabled={disabled}
                onChange={(e) => {
                    e.stopPropagation();
                    onChange();
                }}
                style={{
                    position: "absolute",
                    width: "100%",
                    height: "100%",
                    opacity: 0,
                    cursor: disabled ? "default" : "pointer",
                    margin: 0,
                }}
            />
            <span
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: SIZE,
                    height: SIZE,
                    border: `1px solid ${filled ? CHECKED_BORDER : UNCHECKED_BORDER}`,
                    borderRadius: BORDER_RADIUS,
                    background: filled ? CHECKED_BG : UNCHECKED_BG,
                    pointerEvents: "none",
                }}
            >
                {isChecked && !isIndeterminate && (
                    <svg width="9" height="9" viewBox="0 0 12 12">
                        <path
                            d="M10 3.25L4.7 8.45 2.2 6"
                            fill="none"
                            stroke={CHECK_COLOR}
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </svg>
                )}
                {isIndeterminate && (
                    <span
                        style={{
                            width: 6,
                            height: 2,
                            background: CHECK_COLOR,
                            borderRadius: 1,
                        }}
                    />
                )}
            </span>
        </span>
    );
}

export const VscCheckbox = React.memo(VscCheckboxInner);
