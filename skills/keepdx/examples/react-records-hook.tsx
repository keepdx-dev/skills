// React — useEffect consuming the default `keepdx` singleton (cookie session) + error handling.
import { useEffect, useState } from "react";
import { keepdx, KeepDXApiError } from "@keepdx/sdk";

interface OrderData {
  title: string;
  qty: number;
}

export function useRecords(datasetId: string | null) {
  const [items, setItems] = useState<OrderData[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    if (!datasetId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await keepdx.datasets.listRecords<OrderData>(datasetId);
      setItems(res.items.map((r) => r.data));
    } catch (e) {
      if (e instanceof KeepDXApiError && (e.status === 401 || e.status === 403))
        setError("auth required");
      else if (e instanceof KeepDXApiError && e.status === 404) setError("dataset not found");
      else setError(e instanceof Error ? e.message : "unknown error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId]);

  return { items, loading, error, reload };
}
