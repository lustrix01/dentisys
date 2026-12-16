Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$passed = 0
$failed = 0

function Assert-Equal {
    param(
        $Expected,
        $Actual,
        [string]$Message
    )
    $isEqual = ($null -eq $Expected -and $null -eq $Actual) -or ($null -ne $Expected -and $null -ne $Actual -and $Expected -eq $Actual)
    if ($isEqual) {
        $script:passed++
    }
    else {
        $script:failed++
        Write-Host "FAIL: $Message (expected '$Expected', got '$Actual')"
    }
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$scriptPath = Join-Path $repoRoot 'scripts\release-items.ps1'

$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)
Assert-Equal 0 $parseErrors.Count 'scripts/release-items.ps1 parses with 0 errors'

foreach ($fnName in @('Get-ReleaseItemIds', 'Get-PaperUpdatesPlaceholderProblems')) {
    $fnAst = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $fnName }, $true)
    Assert-Equal $true ($null -ne $fnAst) "Found function $fnName"
    if ($null -ne $fnAst) {
        Invoke-Expression $fnAst.Extent.Text
    }
}

$ids1 = @(Get-ReleaseItemIds 'feat(grades): show Failed on 5.0 with Re-enroll action and per-student privacy (15.9)')
Assert-Equal '15.9' ($ids1 -join ',') 'Ignores literal 5.0 grade and extracts (15.9)'

$ids2 = @(Get-ReleaseItemIds 'feat(associate-dean,classes): one-shot class import (15.1, 15.10, 15.11)')
Assert-Equal '15.1,15.10,15.11' ($ids2 -join ',') 'Extracts multiple parenthetical IDs in order'

$ids3 = @(Get-ReleaseItemIds 'fix(reports): user reports 14.1, 14.2 and 14.3')
Assert-Equal '14.1,14.2,14.3' ($ids3 -join ',') 'Extracts IDs after user reports keyword'

$ids4 = @(Get-ReleaseItemIds 'feat(ui): backlog 12.15 part 1 without 3.0 false positive')
Assert-Equal '12.15' ($ids4 -join ',') 'Extracts ID after backlog keyword and ignores literal 3.0'

$idsLeading = @(Get-ReleaseItemIds 'fix(test): 9.36 trusted-devices 2FA codes no longer fall out of the server window')
Assert-Equal '9.36' ($idsLeading -join ',') 'Extracts leading item ID at start of subject body'

$ids5 = @(Get-ReleaseItemIds 'docs(backlog): move 15.9 to Done (15.9)')
Assert-Equal '' ($ids5 -join ',') 'Skips non-feat/fix/perf commits'

$badPaper = @(
    '| Item | Commits | Status | What changed for users | Paper parts to check |',
    '|---|---|---|---|---|',
    '| 15.1 Test | `Pending commit` | In progress | Changes | Section 3 |',
    '| 15.2 Good | `c4c4fb7d` | Committed, not on production | Good | None |'
)
$paperIssues = @(Get-PaperUpdatesPlaceholderProblems $badPaper)
Assert-Equal 2 $paperIssues.Count 'Flags both Pending commit and In progress placeholders in paper-updates.md'

$cleanPaper = @(
    '| Item | Commits | Status | What changed for users | Paper parts to check |',
    '|---|---|---|---|---|',
    '| 15.9 Item | `304cb849` | On production 2026-12-17 | Changes | None |'
)
$cleanIssues = @(Get-PaperUpdatesPlaceholderProblems $cleanPaper)
Assert-Equal 0 $cleanIssues.Count 'Accepts finalized paper-updates.md rows'

if ($failed -gt 0) {
    Write-Host "FAIL: $passed assertions passed, $failed failed."
    exit 1
}

Write-Host "PASS: $passed assertions passed, 0 failed."
