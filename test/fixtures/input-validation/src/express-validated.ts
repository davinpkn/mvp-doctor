const router = express.Router();

const orderSchema = {
  parse(value: unknown) {
    return value;
  },
};

router.patch("/orders/:id", async (req, res) => {
  const body = orderSchema.parse(req.body);
  res.json(body);
});
