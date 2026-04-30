using System;

namespace DrugSandbox.Data
{
    [Serializable]
    public sealed class PairData
    {
        public string a = string.Empty;
        public string b = string.Empty;
        public int severity;
        public string mechanism_class = string.Empty;
        public string verdict = string.Empty;
        public string management = string.Empty;
    }
}
