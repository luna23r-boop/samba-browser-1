// 판매처 전용 브라우저(src/sellers-app)의 화면
import './index.css'
import { createRoot } from 'react-dom/client'
import { SellersPage } from './pages/SellersPage'

createRoot(document.getElementById('root')!).render(<SellersPage />)
