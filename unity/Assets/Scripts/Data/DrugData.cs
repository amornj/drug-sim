using System;

namespace DrugSandbox.Data
{
    [Serializable]
    public sealed class VitalDeltaData
    {
        public string vital = string.Empty;
        public float amount;
        public string curve = string.Empty;
        public float startSec;
        public float durationSec;
    }

    [Serializable]
    public sealed class BookTextData
    {
        public string mechanism = string.Empty;
        public string flavor = string.Empty;
    }

    [Serializable]
    public sealed class DrugData
    {
        public string id = string.Empty;
        public string? rxcui;
        public string name = string.Empty;
        public string category = string.Empty;
        public bool isCursed;
        public string color = string.Empty;
        public string[] routes = Array.Empty<string>();
        public float onsetSec;
        public float peakSec;
        public float durationSec;
        public VitalDeltaData[] baseEffects = Array.Empty<VitalDeltaData>();
        public string[] cypTags = Array.Empty<string>();
        public string[] stackTags = Array.Empty<string>();
        public BookTextData bookText = new BookTextData();
    }
}
