# pr-assets

Screenshots and recordings shown in pull request descriptions, one folder per
pull request (`<pr-number>/`). This branch is never merged: it keeps PR media
out of `main` and out of PR branches.

Add media with `scripts/pr-assets.sh <pr-number> <file>...` from a checkout of
`main`, and link each file by the commit SHA it prints, so later commits here
never break the link:

    https://github.com/ouijit/ouijit/blob/<sha>/<pr-number>/<file>?raw=true
