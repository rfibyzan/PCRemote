# Local UI font (optional, not in git)

The app uses SF Pro Display when these three files are here, and the Android
system font (Roboto) when they are not:

- `SF-Pro-Display-Regular.otf`
- `SF-Pro-Display-Medium.otf`
- `SF-Pro-Display-Bold.otf`

They are ignored by git (`mobile/.gitignore`) because the font's license does
not allow redistributing it, so a fresh clone never contains them. Put your own
copies here with exactly these names.

- Metro (`npx expo start`) picks them up automatically (`metro.config.js`
  checks the files and aliases `pcremote-local-fonts`). Restart Metro with
  `--clear` after adding or removing them.
- EAS builds still upload them: `.easignore` (repo root, plus `mobile/.easignore`)
  repeats the `.gitignore` rules and re-includes `mobile/assets/fonts/*.otf`.
  Keep `.easignore` in sync when you change a `.gitignore`.

## CI builds (GitHub Actions)

`sfpro.tar.gz.enc` is these three files, tar.gz'd and AES-256 encrypted, so
the public repo never holds the readable font. The Release workflow decrypts
it into this folder when the `SF_FONTS_KEY` repo secret is set; without it the
CI APK uses Roboto. To re-create it after changing the fonts:

```sh
export K=<key>   # same value as the SF_FONTS_KEY secret
tar czf - SF-Pro-Display-Regular.otf SF-Pro-Display-Medium.otf SF-Pro-Display-Bold.otf \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:K -out sfpro.tar.gz.enc
```
