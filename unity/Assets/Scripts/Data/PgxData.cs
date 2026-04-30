using System;

namespace DrugSandbox.Data
{
    [Serializable]
    public sealed class PgxData
    {
        public string generatedAt = string.Empty;
        public string version = string.Empty;
        public string note = string.Empty;
    }
}
