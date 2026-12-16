// Identity is evaluated on the runner before the display inventory is ranked
// or limited. Only the outcome goes back to the runner, never the full tree.
internal static class IdentityCheck
{
    public static bool Matches(IEnumerable<(string Type, string Name)> visible, string expected, string? expired)
    {
        if (string.IsNullOrWhiteSpace(expected)) return false;
        bool matched = false;
        foreach (var (type, name) in visible)
        {
            if (!string.IsNullOrWhiteSpace(expired) && name.Contains(expired, StringComparison.Ordinal))
                return false;
            // An editable value, selection or an arbitrary top-level title cannot prove identity.
            if (type is "Text" or "Button" or "MenuItem" or "Hyperlink" or "StatusBar")
                matched |= name.Trim().Equals(expected.Trim(), StringComparison.Ordinal);
        }
        return matched;
    }
}
