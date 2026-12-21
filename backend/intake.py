"""Normalize different form field names without throwing away custom answers."""
import re
from fastapi import HTTPException
from models import Lead

ALIASES = {
    "name": ["full_name", "name", "your-name", "customer_name", "contact_name"],
    "phone": ["phone_number", "mobile", "phone", "your-phone", "tel", "mobile_number", "whatsapp"],
    "email": ["email", "your-email", "email_address", "work_email"],
    "city": ["city", "your-city", "location"],
    "quantity": ["quantity", "qty"],
    "message": ["message", "your-message", "notes", "requirement", "enquiry"],
}
ATTRIBUTION = ("utm_source", "utm_medium", "utm_campaign", "utm_term",
               "utm_content", "gclid", "fbclid", "landing_page", "referrer")


def source_for(values):
    src = str(values.get("utm_source") or "").strip().lower()
    if values.get("gclid") or src == "google":
        return "google_ads"
    if values.get("fbclid") or src in ("facebook", "instagram", "meta", "fb", "ig"):
        return "meta_ads"
    return ("utm_" + src)[:100] if src else "website"


def normalize(key):
    return re.sub(r"[\W_]+", "", key.casefold())


def clean_fields(values):
    if not isinstance(values, dict) or len(values) > 150:
        raise HTTPException(422, "Send a flat object with at most 150 fields")
    out = {}
    for key, value in values.items():
        if not key or not isinstance(key, str) or len(key) > 250:
            raise HTTPException(422, "Invalid field name")
        if normalize(key) in {"apikey", "crmkey", "password", "accesstoken", "security",
                              "grecaptcharesponse", "nonce", "wpcf7nonce"}:
            continue
        if isinstance(value, list):
            value = ", ".join(str(x) for x in value if isinstance(x, (str, int, float)))
        if value is None or value == "":
            continue
        if not isinstance(value, (int, float, str, bool)) or len(str(value)) > 12000:
            raise HTTPException(422, "Use text, numbers or a list of answers")
        value = str(value).replace(chr(0), "").strip()
        if value:
            out[key] = value
    return out


def mapped_lead(form, raw, event_key=None, ad_id=None):
    fields = clean_fields(raw)
    normalized = {normalize(k): v for k, v in fields.items()}

    def pick(key):
        configured = form.field_map.get(key)
        if configured:
            return fields.get(configured) or normalized.get(normalize(configured))
        return next((normalized[normalize(k)] for k in ALIASES[key] if normalize(k) in normalized), None)

    name = pick("name") or " ".join(normalized.get(k, "") for k in ("firstname", "lastname")).strip()
    phone, email = pick("phone"), pick("email")
    if not (name or phone or email):
        raise HTTPException(422, "No contact field matched. Check name, phone or email mapping")
    extras = {k: v for k, v in fields.items() if k not in ATTRIBUTION}
    attribution = {k: fields[k][:(500 if k in ("landing_page", "referrer") else 255)]
                   for k in ATTRIBUTION if k in fields}
    source = source_for(attribution)
    if form.kind == "meta":
        source = "meta_ads"
        attribution.update(utm_source="meta", utm_medium="lead_form")
        if ad_id:
            attribution["utm_content"] = ad_id
    notes = ["Form: " + form.label]
    for key in ("city", "quantity", "message"):
        if value := pick(key):
            notes.append(f"{key.title()}: {value}")
    return Lead(intake_id=form.id, form_label=form.label, event_key=event_key,
                answers=extras, source=source, status="new", name=name[:255] or None,
                phone=phone[:50] if phone else None, email=email[:255] if email else None,
                notes="\n".join(notes), **attribution)
