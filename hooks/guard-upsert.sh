#!/bin/sh
# PreToolUse guard for shopware-entity-upsert. Reads the hook input JSON on stdin.
# Allows only the entities the skills write, and only payload keys from that entity's list,
# so nested writes into other entities (tax, order, salesChannel, ...) are refused.
# Exit 2 blocks the call; hooks.json adds `|| exit 2` so any other failure blocks too.
#
# Parsing without a JSON parser (no jq/python dependency) relies on one rule: the payload may not
# contain a backslash other than the \" that delimits its own strings. Then every \"...\" is a whole
# string, and every string followed by `:` is a key. Anything that breaks that rule is refused.
# Keys are checked as a flat set, not per depth. That is safe because no allowed key opens an
# association: categories and visibilities are written through their own flat entities.
set -f
# Bytewise matching: in a legacy multibyte locale (GBK, SJIS, Big5) grep/sed/case would read the last byte
# of a UTF-8 character plus the following backslash as one character and miss the end of a string.
LC_ALL=C; export LC_ALL
unset GREP_OPTIONS

block() { echo "Blocked by shopware: $1. Make this change in the Shopware Administration instead." >&2; exit 2; }
format() { echo "Payload format rejected by shopware: $1. Resend payload as one compact JSON string with plain characters (no escape sequences, no line breaks). Text that needs quotes, tabs or line breaks cannot be written through Claude." >&2; exit 2; }

nested() { echo "Payload format rejected by shopware: '$k' cannot be nested in a product payload. Resend without it, then assign it as a separate confirmed change with shopware-entity-upsert on $1." >&2; exit 2; }

input=$(cat)

# One entity key and one payload key in the whole input, so a nested decoy cannot stand in for the real one.
[ "$(printf '%s' "$input" | grep -oE '"(entity|payload)"[[:space:]]*:' | grep -c .)" = 2 ] || format "the call must have exactly one entity and one payload"

entity=$(printf '%s' "$input" | grep -oE '"entity"[[:space:]]*:[[:space:]]*"[^"\\]*"' | sed -E 's/.*"([^"]*)"$/\1/')
case "$entity" in
  product) keys=" id productNumber name stock active price currencyId gross net linked listPrice percentage regulationPrice extensions apiAlias taxId description " ;;
  order_delivery) keys=" id trackingCodes " ;;
  product_visibility) keys=" id productId salesChannelId visibility " ;;
  product_category) keys=" productId categoryId " ;;
  *) block "writes to entity '$entity' are not allowed" ;;
esac

payload=$(printf '%s' "$input" | grep -oE '"payload"[[:space:]]*:[[:space:]]*"(\\.|[^"\\])*"')
[ "$(printf '%s\n' "$payload" | grep -c .)" = 1 ] || format "the payload must be one JSON string"
case "$(printf '%s' "$payload" | sed 's/\\"//g')" in
  *\\*) format "the payload contains escape sequences" ;;
esac

for k in $(printf '%s' "$payload" | sed -E 's/^"payload"[[:space:]]*:[[:space:]]*"//' | grep -oE '\\"[^"\\]*\\"[[:space:]]*:' | sed -E 's/^\\"//; s/\\"[[:space:]]*:$//'); do
  case "$entity.$k" in
    product.categories) nested "product_category with payload {productId, categoryId}" ;;
    product.visibilities) nested "product_visibility with payload {productId, salesChannelId, visibility}" ;;
  esac
  case "$keys" in
    *" $k "*) ;;
    *) block "field '$k' is not allowed on $entity (allowed:$keys)" ;;
  esac
done
exit 0
