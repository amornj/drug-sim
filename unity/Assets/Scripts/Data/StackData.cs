using System;

namespace DrugSandbox.Data
{
    [Serializable]
    public sealed class StackData
    {
        public string domain = string.Empty;
        public string title = string.Empty;
        public string[] matches = Array.Empty<string>();
        public string[] highRiskMatches = Array.Empty<string>();
        public string gameVisual = string.Empty;
    }
}
