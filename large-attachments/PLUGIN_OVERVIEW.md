## What you get

Attach files over BB's 35 MB limit: long screen recordings, reels, archives,
datasets. Drag, paste, or pick one in the composer and, instead of "over the
35MB attachment limit", the composer gets a link to it. The agent receives
the file's absolute path (ACP agents such as Antigravity get a `file://`
resource link) and reads it from disk, so a model that reads video natively
sees the whole file.

Smaller files in the same drop or paste still upload to BB as before.

## Where the files go

Each large file is copied to the BB machine under
`~/.bb/plugin-data/large-attachments/files/<day>/`. Day folders older than
30 days are removed every 6 hours. `bb large-attachments status` shows the
folder and its size; `bb large-attachments clean` removes old folders now.

## Requirements

The thread must run on the BB server's own machine, where the copy lives.
Nothing leaves that machine.
