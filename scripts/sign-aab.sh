#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail

usage() {
  echo "Usage: $0 <unsigned-aab> <signed-aab> <cert-sha256-file>" >&2
}

if [[ $# -ne 3 ]]; then
  usage
  exit 2
fi

in_aab="$1"
out_aab="$2"
cert_file="$3"

[[ -f "$in_aab" ]] || { echo "::error::missing unsigned AAB: $in_aab" >&2; exit 1; }
[[ -f "$cert_file" ]] || { echo "::error::missing cert fingerprint file: $cert_file" >&2; exit 1; }

expected="$(tr -d ' \r\n:' <"$cert_file" | tr 'A-F' 'a-f')"
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::invalid SHA-256 fingerprint in $cert_file" >&2; exit 1; }

[[ -n "${PLAY_UPLOAD_STORE_PASSWORD:-}" && -n "${PLAY_UPLOAD_KEY_ALIAS:-}" ]] \
  || { echo "::error::missing PLAY_UPLOAD_STORE_PASSWORD or PLAY_UPLOAD_KEY_ALIAS" >&2; exit 1; }

if [[ -z "${PLAY_UPLOAD_KEYSTORE_FILE:-}" && -z "${PLAY_UPLOAD_KEYSTORE_B64:-}" ]]; then
  echo "::error::missing PLAY_UPLOAD_KEYSTORE_FILE or PLAY_UPLOAD_KEYSTORE_B64" >&2
  exit 1
fi

export PLAY_UPLOAD_KEY_PASSWORD="${PLAY_UPLOAD_KEY_PASSWORD:-$PLAY_UPLOAD_STORE_PASSWORD}"

umask 077
work_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/sign-aab.XXXXXX")"
stage_aab="$work_dir/signed.aab"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT

if [[ -n "${PLAY_UPLOAD_KEYSTORE_FILE:-}" ]]; then
  [[ -f "$PLAY_UPLOAD_KEYSTORE_FILE" ]] || { echo "::error::missing keystore file: $PLAY_UPLOAD_KEYSTORE_FILE" >&2; exit 1; }
  keystore="$PLAY_UPLOAD_KEYSTORE_FILE"
else
  keystore="$work_dir/upload.jks"
  printf '%s' "$PLAY_UPLOAD_KEYSTORE_B64" | tr -d ' \r\n' | base64 -d >"$keystore"
  unset PLAY_UPLOAD_KEYSTORE_B64
fi

in_toc="$(LC_ALL=C jar tf "$in_aab")"
if grep -qE '^META-INF/.*\.(RSA|EC|DSA|SF)$' <<<"$in_toc"; then
  echo "::error::expected unsigned AAB, found existing META-INF signature in $in_aab" >&2
  exit 1
fi

key_info="$(LC_ALL=C keytool -list -v -keystore "$keystore" -storepass:env PLAY_UPLOAD_STORE_PASSWORD -alias "$PLAY_UPLOAD_KEY_ALIAS")"
alg="$(grep -m1 'Subject Public Key Algorithm:' <<<"$key_info" || true)"
[[ -n "$alg" ]] || { echo "::error::could not determine Subject Public Key Algorithm for alias $PLAY_UPLOAD_KEY_ALIAS" >&2; exit 1; }

sigalg="SHA256withRSA"
[[ "$alg" == *"EC"* ]] && sigalg="SHA256withECDSA"

cp "$in_aab" "$stage_aab"
if ! sign_out="$(LC_ALL=C jarsigner -sigalg "$sigalg" -digestalg SHA-256 \
  -keystore "$keystore" -storepass:env PLAY_UPLOAD_STORE_PASSWORD -keypass:env PLAY_UPLOAD_KEY_PASSWORD \
  "$stage_aab" "$PLAY_UPLOAD_KEY_ALIAS" 2>&1)"; then
  echo "$sign_out" >&2
  exit 1
fi
unset PLAY_UPLOAD_STORE_PASSWORD PLAY_UPLOAD_KEY_PASSWORD

verify_out="$(LC_ALL=C jarsigner -verify "$stage_aab")"
grep -qF "jar verified." <<<"$verify_out" \
  || { echo "::error::jarsigner -verify did not confirm jar verified" >&2; exit 1; }

out_toc="$(LC_ALL=C jar tf "$stage_aab")"
if grep -qiE '(^|/)(.*\.(jks|keystore|p12|pfx))$' <<<"$out_toc"; then
  echo "::error::unexpected keystore file found inside signed AAB" >&2
  exit 1
fi

digests="$(LC_ALL=C keytool -printcert -jarfile "$stage_aab" \
  | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' \
  | tr -d ' :' \
  | tr 'A-F' 'a-f' \
  | sort -u)"
digest_count="$(grep -c . <<<"$digests" || true)"
[[ "$digest_count" == 1 && "$digests" == "$expected" ]] \
  || { echo "::error::signed AAB cert ($digests) != $cert_file ($expected)" >&2; exit 1; }

mkdir -p "$(dirname "$out_aab")"
mv -f "$stage_aab" "$out_aab"
