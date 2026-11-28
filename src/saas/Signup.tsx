import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getAuth, createUserWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, doc, setDoc } from 'firebase/firestore';

export default function Signup() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [storeName, setStoreName] = useState('');
  const navigate = useNavigate();

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const auth = getAuth();
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;
      
      const db = getFirestore();
      const tenantId = user.uid; // Simple tenant ID based on UID

      await setDoc(doc(db, 'tenants', tenantId), {
        ownerId: user.uid,
        storeName: storeName,
        trialStartedAt: Date.now(),
        trialExpiresAt: Date.now() + 5 * 24 * 60 * 60 * 1000,
        status: 'trial'
      });

      navigate('/admin');
    } catch (error) {
      console.error('Error signing up:', error);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#f8f7f5]">
      <form onSubmit={handleSignup} className="bg-white p-8 rounded-lg shadow-md w-full max-w-md">
        <h1 className="text-2xl font-bold mb-6 text-stone-800">Criar sua Conta SaaS</h1>
        <input type="text" placeholder="Nome da Loja" value={storeName} onChange={e => setStoreName(e.target.value)} className="w-full p-2 mb-4 border rounded" required />
        <input type="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} className="w-full p-2 mb-4 border rounded" required />
        <input type="password" placeholder="Senha" value={password} onChange={e => setPassword(e.target.value)} className="w-full p-2 mb-4 border rounded" required />
        <button type="submit" className="w-full bg-orange-500 text-white p-2 rounded">Cadastrar (Teste de 5 dias)</button>
      </form>
    </div>
  );
}
