# dotfiles

These dotfiles are managed with chezmoi and are primarily for macOS. The repo assumes Homebrew, zsh, tmux, Neovim, and jj. It also contains a `run_onchange_brew-packages.sh.tmpl` script, so `chezmoi apply` installs the Homebrew formulae and casks listed there when that script changes.

## Fresh machine bootstrap

On a new macOS machine, install the Xcode command line tools first:

```sh
xcode-select --install
```

Then install Homebrew:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

Install chezmoi:

```sh
brew install chezmoi
```

Pull and apply the dotfiles:

```sh
chezmoi init --apply https://github.com/sebvilhelm/dotfiles.git
```

The first run generates the chezmoi config from `.chezmoi.toml.tmpl` and prompts for `github_signing_key`, the SSH signing program (`1password`, `ssh-keygen`, or `custom`), and whether the machine should apply work-specific settings. On work machines it also prompts for `lunar_name` and `lunar_email`. Provide the values you want used by the included git/jj signing and work git config.

If the template data changes later, regenerate the config and re-apply with:

```sh
chezmoi apply --init
```

## Machine-specific notes

Work-specific files are only applied when `work_laptop` is true in chezmoi data.

## After the first apply

If you use the included git/jj signing setup with the `1password` signing program, sign in to the 1Password app after the Brew bundle installs it. The configs call `/Applications/1Password.app/Contents/MacOS/op-ssh-sign`. If you choose `ssh-keygen`, git uses its default `gpg.ssh.program` of `ssh-keygen` and jj uses its default SSH signing backend program from `PATH`.

The git config also uses `gh auth git-credential`, so authenticate GitHub once:

```sh
gh auth login
```

`tmux` expects TPM to exist:

```sh
git clone https://github.com/tmux-plugins/tpm ~/.tmux/plugins/tpm
```

Then start tmux and press `Ctrl-a I` once to install plugins. The tmux prefix in this config is `Ctrl-a`.

Rex uses the same `Ctrl-a` prefix as Herdr. Run `rex config reload` after applying the dotfiles, then run **Apply Ghostty and Herdr Preferences** once from Rex's command palette. The action sets the Mac client preferences and imports Gruvbox Dark from `/Applications/Ghostty.app`.

`Ctrl-a` then `Shift-n`, `Cmd-Shift-n`, and **New Session (Follow Directory)** create a session whose label follows the first Zsh shell's directory. Renaming it manually overrides the automatic label; other panes and existing sessions are left alone.

If you want a local Neovim build, clone `neovim/neovim`, install its build dependencies, and build it with `make CMAKE_BUILD_TYPE=Release`.

Open `nvim` once to let `lazy.nvim` clone and install plugins.

Neovim runs `rust-analyzer` through `lspmux`. The Brew bundle installs both and starts the `lspmux` service at login. To check it:

```sh
brew services list
lspmux status
```

Homebrew writes the service log to `$(brew --prefix)/var/log/lspmux.log`.

Firefox settings are applied via a managed `user.js` in the active Firefox profile, and selected extensions are copied into that profile's `extensions/` directory. Launch Firefox once so it creates a profile, quit Firefox, run `chezmoi apply` again, and then launch Firefox again. If macOS denies the terminal access to the Firefox profile data, both hooks skip it. Run `chezmoi apply` from a terminal with access if you want to apply the Firefox settings and extensions.

One local extra is still referenced but not managed here. Add it manually if you use it:

- `~/lunar.zsh`

Finally, start a fresh shell:

```sh
exec zsh
```
