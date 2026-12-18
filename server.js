require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const path = require('path');
const multer = require('multer'); // <-- Добавлено для обработки multipart/form-data
const cookieParser = require('cookie-parser');
const fs = require('fs');

const app = express();
const upload = multer(); // Инициализация multer

// Middleware
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname, 'public/one')));
app.use(express.json());
app.use(cookieParser());
app.use(upload.none()); // <-- Важно: позволяет парсить FormData с файлами/текстом

// Маршрут для отдачи статических изображений из папки public/images
app.get('/images/:filename', (req, res) => {
    const { filename } = req.params;
    
    // Защита от выхода за пределы папки
    if (!filename || filename.includes('..') || filename.includes('/')) {
        return res.status(400).json({ message: 'Некорректное имя файла' });
    }

    const filePath = path.join(__dirname, 'public', 'images', filename);
    
    fs.access(filePath, fs.constants.F_OK, (err) => {
        if (err) {
            return res.status(404).json({ message: 'Файл не найден' });
        }
        
        // Определяем MIME-тип по расширению
        const ext = path.extname(filename).toLowerCase();
        let contentType = 'application/octet-stream';
        
        switch(ext) {
            case '.png':  contentType = 'image/png'; break;
            case '.jpg':
            case '.jpeg': contentType = 'image/jpeg'; break;
            case '.gif':  contentType = 'image/gif'; break;
            case '.svg':  contentType = 'image/svg+xml'; break;
        }
        
        res.setHeader('Content-Type', contentType);
        res.sendFile(filePath);
    });
});

// Настройка почты через Nodemailer
let transporter;
async function setupMailer() {
    try {
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: parseInt(process.env.SMTP_PORT),
            secure: false,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });
        await transporter.verify();
        console.log('Почта настроена');
    } catch (err) {
        console.error('Ошибка настройки почты:', err);
    }
}
setupMailer();

// Проверка токена из куки
function authenticateToken(req, res, next) {
    const token = req.cookies.token || req.headers['authorization']?.split(' ')[1];
    if (!token) return res.redirect('/auth');

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) {
            res.clearCookie('token');
            return res.redirect('/auth');
        }
        req.user = user; // { id, email, name }
        next();
    });
}

// Регистрация пользователя (без БД — просто выдаём токен)
app.post('/api/register', (req, res) => {
    const { surname, name, patronymic, phone, email, password, confirm } = req.body;
    if (!surname || !name || !phone || !email || !password || !confirm) 
        return res.status(400).json({ message: 'Заполните все поля' });
    if (password !== confirm) return res.status(400).json({ message: 'Пароли не совпадают' });

    // Для демо-версии: любой пользователь регистрируется успешно
    const user = { 
        id: Date.now().toString(),
        surname: surname,
        name: name,
        patronymic: patronymic || '',
        phone: phone,
        email: email
    };

    const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    
    res.json({ 
        message: 'Регистрация успешна!', 
        user: user 
    });
});

// Авторизация пользователя (без проверки пароля в БД)
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ message: 'Заполните все поля' });

    // В реальном проекте здесь должна быть проверка пароля
    // Для демо-версии считаем, что любой пароль подходит
    const user = { 
        id: Date.now().toString(),
        email: email,
        name: email.split('@')[0]
    };

    const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    
    res.json({ 
        message: 'Вход выполнен успешно',
        user: user 
    });
});

// Выход из системы
app.post('/api/logout', (req, res) => {
    res.clearCookie('token');
    res.json({ message: 'Вы вышли из системы' });
});

// Отправка жалобы на почту
app.post('/api/send-complaint', async (req, res) => {
    if (!transporter) return res.status(500).json({ message: 'Сервис почты недоступен' });

    const data = req.body; // Теперь данные приходят сюда
    
    let text = `НОВАЯ ЖАЛОБА ОТ ЗАСТРАХОВАННОГО ЛИЦА\n\n`;
    text += `Данные заявителя:\nФИО: ${data.surname} ${data.name} ${data.patronymic}\nТелефон: ${data.phone}\nEmail: ${data.email}\nПолис ОМС: ${data.policy}\nРегион: ${data.region}\nАдрес: ${data.address}\n\n`;
    text += `Медицинская организация: ${data.org_name}\nВрач: ${data.doctor_fio || 'Не указан'}\nДата события: ${data.event_date}\nВид помощи: ${data.help_type}\nКатегория обращения: ${data.category}\n\n`;
    text += `Суть обращения:\n${data.message}\n\n`;
    text += `Требования:\n`;
    if (Array.isArray(data.requirements)) {
        data.requirements.forEach(req => text += `- ${req}\n`);
    } else if (typeof data.requirements === 'string') {
        text += `${data.requirements}\n`;
    }
    text += `\nСпособ получения ответа: ${data.answer_method === 'email' ? 'На электронную почту' : 'Заказным письмом'}\n`;

    const mailOptions = {
        from: `"РЕСО-Мед Жалобы" <${process.env.SMTP_USER}>`,
        to: process.env.ADMIN_EMAIL,
        subject: `Жалоба от застрахованного лица: ${data.surname} ${data.name}`,
        text: text
    };

    try {
        await transporter.sendMail(mailOptions);
        res.json({ success: true, message: 'Жалоба успешно отправлена!' });
    } catch (error) {
        console.error('Ошибка отправки письма:', error);
        res.status(500).json({ success: false, message: 'Ошибка при отправке письма' });
    }
});

// Маршруты страниц
app.get('/', authenticateToken, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'one.html'));
});

app.get('/complaint', authenticateToken, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'complaint.html'));
});

app.get('/auth', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});
