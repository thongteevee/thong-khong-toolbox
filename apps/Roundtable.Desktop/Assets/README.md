Roundtable Desktop and Inno Setup artwork (`Roundtable.ico`, `roundtable-logo.png`, `wizard-*.bmp`, and `wizard-small-*.bmp`), rendered using `System.Drawing` on a `#0d1117` dark theme.
To regenerate the assets into a fresh output directory (the script uses `CreateNew` and never overwrites existing files):
`powershell -ExecutionPolicy Bypass -File .\Build-RoundtableArt.ps1 -OutputDirectory .\out`
