# QA identity swap

Builds installed on this machine for device QA use the bundle
`com.dshm.dshmstartupqa`, because the shipping `com.dshm.dshclient` identity
cannot be side-loaded here. These two scripts swap and restore that identity.

```sh
node tools/qa-identity/apply.mjs      # identity + local signing material
# ... devecocli build --product default --modules entry@default --build-mode debug
# ... hdc install -r entry/build/default/outputs/default/entry-default-signed.hap
node tools/qa-identity/restore.mjs    # back to the shipping identity
```

`apply.mjs` backs the four touched files up under `tools/qa-identity/backup/`
with a sha256 manifest; `restore.mjs` refuses to write a backup that changed on
disk ("backup drift"). Always run restore before committing.

## Where the signing block comes from

`qa-signing.json` is machine specific (absolute paths under `~/.ohos/config`
and DevEco-encrypted passwords), so it is not committed. Regenerate it once:

```sh
node tools/qa-identity/apply.mjs          # identity only; no signing block yet
devecocli signature generate --type debug # writes a fresh local signing config
node -e "..."                             # copy certpath/keyPassword/profile/
                                          # storeFile/storePassword into
                                          # tools/qa-identity/qa-signing.json
node tools/qa-identity/restore.mjs
```

Do not hand-write `signingConfigs`: the passwords are DevEco-encrypted and only
match the material `signature generate` just produced.
