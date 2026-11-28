import { useEffect, useState } from 'react';
import { getFirestore, collection, query, where, getDocs } from 'firebase/firestore';
import { useTenant } from './useTenant';

export default function ProductList() {
  const { tenantId } = useTenant();
  const [products, setProducts] = useState<any[]>([]);

  useEffect(() => {
    if (!tenantId) return;

    const fetchProducts = async () => {
      const db = getFirestore();
      const q = query(collection(db, 'products'), where('tenantId', '==', tenantId));
      const querySnapshot = await getDocs(q);
      setProducts(querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    };

    fetchProducts();
  }, [tenantId]);

  return (
    <div>
      <h2>Seus Produtos</h2>
      <ul>
        {products.map(p => <li key={p.id}>{p.name}</li>)}
      </ul>
    </div>
  );
}
