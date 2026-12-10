"use client";

import { useEffect, useRef, useState } from "react";
import { GlassCardUI, PillButtonUI, ToggleSwitchUI } from "@mike/ui";
import { readFileAsDataUrl } from "@/app/components/signing/pdfPages";
import { SignaturePreview } from "@/app/components/signing/SignaturePreview";
import { useMfaRetry } from "@/app/hooks/useMfaRetry";
import {
    updateSigningSettings,
    type SignatureLayout,
    type SignatureStyle,
    type SigningSettings,
    type SigningSettingsUpdate,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { SettingsHeading } from "./SettingsHeading";
import { Disclosure } from "@/app/components/ui/disclosure";
import { SettingsRow } from "./SettingsRow";
import { SettingsSelectRow } from "./SettingsSelectRow";
import { SettingsDescription, SettingsLabel } from "./SettingsText";
import { SETTINGS_CONTROL_CLASS, SettingsTextInput } from "./SettingsTextInput";

/** Mirrors the profile-image limit the backend applies to the signature image. */
const MAX_IMAGE_BYTES = 512 * 1024;

const LAYOUT_OPTIONS = [
    {
        value: "text",
        label: "Text only",
        description: "Your name, the date and the other lines you choose.",
    },
    {
        value: "image_and_text",
        label: "Image and text",
        description: "Your signature image on the left, the text beside it.",
    },
    {
        value: "image",
        label: "Image only",
        description: "Only your signature image, with no text.",
    },
];

const LANGUAGE_OPTIONS = [
    { value: "cs", label: "Czech", description: "The signature's text is in Czech." },
    { value: "en", label: "English", description: "The signature's text is in English." },
];

const SIZE_OPTIONS = [
    { value: "7", label: "Small", description: "Small text, for a signature in a tight space." },
    { value: "9", label: "Medium", description: "The usual size of the signature's text." },
    { value: "11", label: "Large", description: "Large text, easier to read on a printed page." },
];

const COLOR_OPTIONS = [
    { value: "#1f2937", label: "Dark gray", description: "Dark gray text." },
    { value: "#000000", label: "Black", description: "Black text." },
    { value: "#1d4ed8", label: "Blue", description: "Blue text, like a pen." },
];

const LINE_TOGGLES: {
    key:
        | "show_label"
        | "show_name"
        | "show_date"
        | "show_reason"
        | "show_location"
        | "show_issuer";
    label: string;
    description: string;
    /** A line whose text is typed at signing can start from a stored default. */
    preset?: {
        key: "default_reason" | "default_location";
        id: string;
        label: string;
    };
}[] = [
    {
        key: "show_label",
        label: "Heading",
        description: "A first line saying the document was signed electronically.",
    },
    {
        key: "show_name",
        label: "Name",
        description: "The name in your certificate.",
    },
    {
        key: "show_date",
        label: "Date and time",
        description: "When you signed, with the time zone.",
    },
    {
        key: "show_reason",
        label: "Reason",
        description: "The reason you give when signing, if any.",
        preset: {
            key: "default_reason",
            id: "signature-default-reason",
            label: "Default reason",
        },
    },
    {
        key: "show_location",
        label: "Place",
        description: "The place you give when signing, if any.",
        preset: {
            key: "default_location",
            id: "signature-default-place",
            label: "Default place",
        },
    },
    {
        key: "show_issuer",
        label: "Certificate issuer",
        description: "Who issued your certificate.",
    },
];

/** Mirrors the longest reason or place the backend lets a signature carry. */
const MAX_PRESET_LENGTH = 200;

/** Picks the listed option nearest to a stored number. */
function nearestSize(size: number): string {
    return SIZE_OPTIONS.reduce((best, option) =>
        Math.abs(Number(option.value) - size) < Math.abs(Number(best.value) - size)
            ? option
            : best,
    ).value;
}

/**
 * How a visible signature looks on the page. Every change is saved at once
 * and drawn by the server, so the preview is the signature itself.
 */
export function SigningAppearanceSection({
    style: savedStyle,
    image: savedImage,
    onSaved,
}: {
    style: SignatureStyle;
    image: string | null;
    onSaved: (settings: SigningSettings) => void;
}) {
    const [style, setStyle] = useState(savedStyle);
    const [image, setImage] = useState(savedImage);
    const [customText, setCustomText] = useState(savedStyle.custom_text);
    const [presets, setPresets] = useState({
        default_reason: savedStyle.default_reason,
        default_location: savedStyle.default_location,
    });
    const [error, setError] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const mfa = useMfaRetry();
    // Saves run one after another, so an older answer never lands on a
    // newer choice.
    const queue = useRef<Promise<void>>(Promise.resolve());
    const mounted = useRef(true);
    useEffect(
        () => () => {
            mounted.current = false;
        },
        [],
    );

    function save(update: SigningSettingsUpdate) {
        setError(null);
        queue.current = queue.current.then(async () => {
            try {
                const saved = await updateSigningSettings(update);
                if (mounted.current) onSaved(saved);
            } catch (cause) {
                if (!mounted.current) return;
                if (!mfa.intercept(cause, () => save(update)))
                    setError(userFacingApiError(cause, "The signature appearance could not be saved. Try again."));
            }
        });
    }

    function change(patch: Partial<SignatureStyle>) {
        const next = { ...style, ...patch };
        setStyle(next);
        save({ style: next });
    }

    async function pickImage(file: File) {
        if (!/^image\/(png|jpeg)$/.test(file.type)) {
            setError("The signature image must be a PNG or JPEG image.");
            return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
            setError("The signature image is too large. Use an image of at most 512 KB.");
            return;
        }
        try {
            const dataUrl = await readFileAsDataUrl(file);
            setImage(dataUrl);
            // An image nobody sees is not what the person uploaded it for.
            if (style.layout === "text") {
                const next = { ...style, layout: "image_and_text" as const };
                setStyle(next);
                save({ image: dataUrl, style: next });
            } else save({ image: dataUrl });
        } catch {
            setError("The image could not be read. Choose another one.");
        }
    }

    const showsText = style.layout !== "image";
    const showsImage = style.layout !== "text";

    return (
        <section className="space-y-3">
            <SettingsHeading id="signature-appearance">
                Signature appearance
            </SettingsHeading>
            <SettingsDescription>
                How a visible signature looks on the page. You choose its place and size when you sign.
            </SettingsDescription>
            {error ? (
                <p role="alert" className="text-sm text-red-600">
                    {error}
                </p>
            ) : null}
            <GlassCardUI>
                <SettingsRow layout="stacked">
                    <SettingsLabel>Preview</SettingsLabel>
                    {/* A page-white ground: the signature is drawn for paper. */}
                    <div className="flex justify-center rounded-lg bg-white p-4 ring-1 ring-gray-200">
                        <SignaturePreview
                            style={style}
                            image={image}
                            width={220}
                            height={80}
                            className="w-full max-w-[330px]"
                        />
                    </div>
                </SettingsRow>
                <SettingsSelectRow
                    id="signature-layout"
                    label="Layout"
                    options={LAYOUT_OPTIONS}
                    value={style.layout}
                    onChange={(value) => change({ layout: value as SignatureLayout })}
                />
                <SettingsRow>
                    <div className="min-w-0 space-y-1">
                        <SettingsLabel>Signature image</SettingsLabel>
                        <SettingsDescription>
                            {image
                                ? showsImage
                                    ? "A picture of your handwritten signature or a stamp."
                                    : "Saved, but the layout is text only, so it is not drawn."
                                : "A picture of your handwritten signature or a stamp, as a PNG or JPEG."}
                        </SettingsDescription>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <input
                            ref={input}
                            type="file"
                            accept="image/png,image/jpeg"
                            className="hidden"
                            aria-label="Signature image"
                            onChange={(event) => {
                                const picked = event.target.files?.[0];
                                event.target.value = "";
                                if (picked) void pickImage(picked);
                            }}
                        />
                        {image ? (
                            <PillButtonUI
                                tone="white"
                                size="sm"
                                onClick={() => {
                                    setImage(null);
                                    save({ image: null });
                                }}
                            >
                                Remove image
                            </PillButtonUI>
                        ) : null}
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            onClick={() => input.current?.click()}
                        >
                            {image ? "Replace image" : "Upload image"}
                        </PillButtonUI>
                    </div>
                </SettingsRow>
            </GlassCardUI>

            <Disclosure label="More options" contentClassName="space-y-3">
                {showsText ? (
                    <GlassCardUI>
                        <SettingsSelectRow
                            id="signature-language"
                            label="Language of the text"
                            options={LANGUAGE_OPTIONS}
                            value={style.language}
                            onChange={(value) => change({ language: value as "cs" | "en" })}
                        />
                        {LINE_TOGGLES.map((line) => {
                            const preset = line.preset;
                            const toggle = (
                                <>
                                    <div className="min-w-0 space-y-1">
                                        <SettingsLabel>{line.label}</SettingsLabel>
                                        <SettingsDescription>{line.description}</SettingsDescription>
                                    </div>
                                    <ToggleSwitchUI
                                        checked={style[line.key]}
                                        aria-label={line.label}
                                        onCheckedChange={(checked) =>
                                            change({ [line.key]: checked })
                                        }
                                    />
                                </>
                            );
                            if (!preset)
                                return <SettingsRow key={line.key}>{toggle}</SettingsRow>;
                            // The switch keeps its place in the row whether or
                            // not the field under it is shown.
                            return (
                                <SettingsRow key={line.key} layout="stacked">
                                    <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                        {toggle}
                                    </div>
                                    {style[line.key] ? (
                                        <div className="min-w-0 space-y-1">
                                            <label
                                                htmlFor={preset.id}
                                                className="block text-sm font-medium text-gray-700"
                                            >
                                                {preset.label}
                                            </label>
                                            <SettingsTextInput
                                                id={preset.id}
                                                type="text"
                                                maxLength={MAX_PRESET_LENGTH}
                                                value={presets[preset.key]}
                                                aria-describedby={`${preset.id}-hint`}
                                                onChange={(event) =>
                                                    setPresets((current) => ({
                                                        ...current,
                                                        [preset.key]: event.target.value,
                                                    }))
                                                }
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter")
                                                        event.currentTarget.blur();
                                                }}
                                                onBlur={() => {
                                                    const value = presets[preset.key].trim();
                                                    setPresets((current) => ({
                                                        ...current,
                                                        [preset.key]: value,
                                                    }));
                                                    if (value !== style[preset.key])
                                                        change({ [preset.key]: value });
                                                }}
                                            />
                                            <p
                                                id={`${preset.id}-hint`}
                                                className="text-sm text-gray-500"
                                            >
                                                Filled in for you when you sign. You can still change it for each signature.
                                            </p>
                                        </div>
                                    ) : null}
                                </SettingsRow>
                            );
                        })}
                        <SettingsRow layout="stacked">
                            <div className="min-w-0 space-y-1">
                                <label
                                    htmlFor="signature-custom-text"
                                    className="text-sm font-medium text-gray-700"
                                >
                                    Your own text
                                </label>
                                <SettingsDescription>
                                    Up to three lines added under the others, such as your position or registration number.
                                </SettingsDescription>
                            </div>
                            <textarea
                                id="signature-custom-text"
                                rows={3}
                                value={customText}
                                onChange={(event) =>
                                    setCustomText(
                                        event.target.value.split("\n").slice(0, 3).join("\n"),
                                    )
                                }
                                onBlur={() => {
                                    if (customText !== style.custom_text)
                                        change({ custom_text: customText });
                                }}
                                className={`resize-none py-2 ${SETTINGS_CONTROL_CLASS}`}
                            />
                        </SettingsRow>
                        <SettingsSelectRow
                            id="signature-font-size"
                            label="Text size"
                            options={SIZE_OPTIONS}
                            value={nearestSize(style.font_size)}
                            onChange={(value) => change({ font_size: Number(value) })}
                        />
                        <SettingsSelectRow
                            id="signature-color"
                            label="Text color"
                            options={
                                COLOR_OPTIONS.some((option) => option.value === style.color)
                                    ? COLOR_OPTIONS
                                    : [
                                          ...COLOR_OPTIONS,
                                          {
                                              value: style.color,
                                              label: "Custom",
                                              description: "A color set elsewhere.",
                                          },
                                      ]
                            }
                            value={style.color}
                            onChange={(value) => change({ color: value })}
                        />
                    </GlassCardUI>
                ) : null}

                <GlassCardUI>
                    <SettingsRow>
                        <div className="min-w-0 space-y-1">
                            <SettingsLabel>Border</SettingsLabel>
                            <SettingsDescription>
                                A thin line around the signature.
                            </SettingsDescription>
                        </div>
                        <ToggleSwitchUI
                            checked={style.border}
                            aria-label="Border"
                            onCheckedChange={(checked) => change({ border: checked })}
                        />
                    </SettingsRow>
                    <SettingsRow>
                        <div className="min-w-0 space-y-1">
                            <SettingsLabel>Background</SettingsLabel>
                            <SettingsDescription>
                                A light fill behind the signature, so it stands out from the text around it.
                            </SettingsDescription>
                        </div>
                        <ToggleSwitchUI
                            checked={style.background}
                            aria-label="Background"
                            onCheckedChange={(checked) => change({ background: checked })}
                        />
                    </SettingsRow>
                </GlassCardUI>
            </Disclosure>
            {mfa.popup}
        </section>
    );
}
